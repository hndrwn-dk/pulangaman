import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type pg from 'pg';

/**
 * Route-level access checks against a real Postgres. Skipped when no database
 * is reachable. Uses the local "dev:" token stub, so Firebase must stay unset.
 */
process.env.FIREBASE_PROJECT_ID = '';

let pool: pg.Pool;
let server: Server | undefined;
let base = '';
let unavailable: string | false = false;
const userIds: string[] = [];
const schoolIds: string[] = [];
const run = randomUUID().slice(0, 8);

type Reply = { status: number; body: Record<string, unknown> };

async function call(method: string, path: string, uid: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer dev:${uid}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

type TestUser = { id: string; uid: string };

async function makeUser(...roles: string[]): Promise<TestUser> {
  const id = randomUUID();
  const uid = `access-${run}-${id}`;
  await pool.query(
    `INSERT INTO users (id, firebase_uid, phone, name) VALUES ($1, $2, $3, 'Access Test')`,
    [id, uid, `+999${id.replace(/\D/g, '').padEnd(12, '0').slice(0, 12)}`],
  );
  userIds.push(id);
  for (const role of roles) {
    await pool.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, $2)`, [id, role]);
  }
  if (roles.includes('child')) {
    await pool.query(`INSERT INTO child_profiles (user_id) VALUES ($1)`, [id]);
  }
  return { id, uid };
}

async function makeFamily(): Promise<{ parent: TestUser; child: TestUser }> {
  const parent = await makeUser('parent');
  const child = await makeUser('child');
  await pool.query(`INSERT INTO parent_children (parent_id, child_id) VALUES ($1, $2)`, [
    parent.id,
    child.id,
  ]);
  return { parent, child };
}

async function rolesOf(userId: string): Promise<string[]> {
  const rows = await pool.query<{ role: string }>(
    `SELECT role::text AS role FROM user_roles WHERE user_id = $1`,
    [userId],
  );
  return rows.rows.map((r) => r.role).sort();
}

async function deviceOwners(installationId: string): Promise<string[]> {
  const rows = await pool.query<{ child_id: string }>(
    `SELECT child_id FROM child_devices WHERE installation_id = $1`,
    [installationId],
  );
  return rows.rows.map((r) => r.child_id).sort();
}

const session = (role: string) => ({ name: 'Access Test', phone: '+999000000000', role });

before(async () => {
  ({ pool } = await import('../db/pool.js'));
  const { createApp } = await import('../app.js');
  try {
    await pool.query('SELECT 1 FROM child_devices LIMIT 1');
  } catch (error) {
    unavailable = `database unavailable (${String((error as { code?: string }).code ?? error)})`;
  }
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (!unavailable) {
    await pool.query(`DELETE FROM schools WHERE id = ANY($1::uuid[])`, [schoolIds]);
    await pool.query(
      `DELETE FROM audit_events
       WHERE actor_id = ANY($1::uuid[]) OR subject_child_id = ANY($1::uuid[])`,
      [userIds],
    );
    await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
  }
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  await pool.end();
});

function dbTest(name: string, fn: () => Promise<void>): void {
  it(name, async (t) => {
    if (unavailable) {
      t.skip(unavailable);
      return;
    }
    await fn();
  });
}

describe('session roles', () => {
  dbTest('rejects school_admin as a requested role', async () => {
    const user = await makeUser('parent');
    const res = await call('POST', '/api/v1/auth/session', user.uid, session('school_admin'));
    assert.equal(res.status, 400);
    assert.deepEqual(await rolesOf(user.id), ['parent']);
  });

  for (const role of ['parent', 'guardian']) {
    dbTest(`does not add the ${role} role to a parent-managed child`, async () => {
      const { child } = await makeFamily();
      const res = await call('POST', '/api/v1/auth/session', child.uid, session(role));
      assert.equal(res.status, 403);
      assert.equal(res.body.error, 'role_not_allowed');
      assert.deepEqual(await rolesOf(child.id), ['child']);
    });
  }

  dbTest('still signs a managed child in as child', async () => {
    const { child } = await makeFamily();
    const res = await call('POST', '/api/v1/auth/session', child.uid, session('child'));
    assert.equal(res.status, 201);
  });

  dbTest('still lets a guardian become a parent', async () => {
    const user = await makeUser('guardian');
    const res = await call('POST', '/api/v1/auth/session', user.uid, session('parent'));
    assert.equal(res.status, 201);
    assert.deepEqual(await rolesOf(user.id), ['guardian', 'parent']);
  });
});

describe('guardian role', () => {
  dbTest('is not added to a parent-managed child that accepts an invite', async () => {
    const { child } = await makeFamily();
    const { parent, child: other } = await makeFamily();
    await pool.query(
      `INSERT INTO child_approved_guardians (child_id, guardian_id, approved_by_parent_id)
       VALUES ($1, $2, $3)`,
      [other.id, child.id, parent.id],
    );
    const res = await call('POST', '/api/v1/guardians/accept', child.uid, { childId: other.id });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'role_not_allowed');
    assert.deepEqual(await rolesOf(child.id), ['child']);
  });

  dbTest('is not added to a parent-managed child that redeems a code', async () => {
    const { child } = await makeFamily();
    const { parent, child: other } = await makeFamily();
    const invite = await call('POST', '/api/v1/guardian-invites', parent.uid, {
      childId: other.id,
    });
    assert.equal(invite.status, 201);
    const res = await call('POST', '/api/v1/guardian-invites/redeem', child.uid, {
      code: invite.body.code,
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'role_not_allowed');
    assert.deepEqual(await rolesOf(child.id), ['child']);
  });
});

describe('child creation', () => {
  const newChild = { name: 'New Child', phone: '+999111111111' };

  dbTest('requires the parent role', async () => {
    const { child } = await makeFamily();
    const res = await call('POST', '/api/v1/children', child.uid, newChild);
    if (res.body.id) userIds.push(String(res.body.id));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'parent_role_required');
  });

  dbTest('works for a parent', async () => {
    const parent = await makeUser('parent');
    const res = await call('POST', '/api/v1/children', parent.uid, newChild);
    if (res.body.id) userIds.push(String(res.body.id));
    assert.equal(res.status, 201);
  });
});

describe('school creation', () => {
  dbTest('requires an existing school_admin role', async () => {
    const user = await makeUser('parent');
    const res = await call('POST', '/api/v1/schools', user.uid, { name: 'School' });
    if (res.body.id) schoolIds.push(String(res.body.id));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'school_admin_required');
    assert.deepEqual(await rolesOf(user.id), ['parent']);
  });

  dbTest('works for a school admin, who then administers the school', async () => {
    const user = await makeUser('school_admin');
    const res = await call('POST', '/api/v1/schools', user.uid, { name: 'School' });
    if (res.body.id) schoolIds.push(String(res.body.id));
    assert.equal(res.status, 201);
    const roster = await call('GET', `/api/v1/schools/${String(res.body.id)}/roster`, user.uid);
    assert.equal(roster.status, 200);
  });

  dbTest('administering a school needs the role as well as the assignment', async () => {
    const user = await makeUser('school_admin');
    const created = await call('POST', '/api/v1/schools', user.uid, { name: 'School' });
    const schoolId = String(created.body.id);
    schoolIds.push(schoolId);
    await pool.query(`DELETE FROM user_roles WHERE user_id = $1`, [user.id]);

    const roster = await call('GET', `/api/v1/schools/${schoolId}/roster`, user.uid);
    assert.equal(roster.status, 403);
    assert.equal(roster.body.error, 'school_admin_required');
    const list = await call('GET', '/api/v1/schools', user.uid);
    assert.deepEqual(list.body.schools, []);
  });
});

describe('device ownership', () => {
  dbTest('each child registers the same installation separately', async () => {
    const { child } = await makeFamily();
    const { child: other } = await makeFamily();
    const body = { installationId: `android-${child.id}` };
    const first = await call('POST', '/api/v1/policies/device', child.uid, body);
    assert.equal(first.status, 201);
    const res = await call('POST', '/api/v1/policies/device', other.uid, body);
    assert.equal(res.status, 201);
    assert.notEqual(res.body.id, first.body.id);
    assert.deepEqual(await deviceOwners(body.installationId), [child.id, other.id].sort());
  });

  dbTest('device registration can be repeated by its owner', async () => {
    const { child } = await makeFamily();
    const body = { installationId: `android-${child.id}` };
    const first = await call('POST', '/api/v1/policies/device', child.uid, body);
    const second = await call('POST', '/api/v1/policies/device', child.uid, body);
    assert.equal(second.status, 201);
    assert.equal(second.body.id, first.body.id);
  });

  dbTest('telemetry from the same installation stays with each child', async () => {
    const { child } = await makeFamily();
    const { child: other } = await makeFamily();
    const body = {
      installationId: `android-${child.id}`,
      events: [
        {
          clientEventId: `evt-${randomUUID()}`,
          kind: 'usage',
          packageName: 'com.example',
          durationSeconds: 60,
          recordedAt: new Date().toISOString(),
        },
      ],
    };
    const first = await call('POST', '/api/v1/telemetry/batch', child.uid, body);
    assert.equal(first.status, 202);
    const res = await call('POST', '/api/v1/telemetry/batch', other.uid, body);
    assert.equal(res.status, 202);
    assert.deepEqual(await deviceOwners(body.installationId), [child.id, other.id].sort());
  });
});

describe('policy acknowledgement', () => {
  async function publishPolicy(family: { parent: TestUser; child: TestUser }) {
    const res = await call('PUT', `/api/v1/policies/${family.child.id}`, family.parent.uid, {});
    assert.equal(res.status, 201);
    return { policyId: String(res.body.id), version: Number(res.body.version) };
  }

  async function registerDevice(child: TestUser): Promise<string> {
    const installationId = `android-${child.id}`;
    const res = await call('POST', '/api/v1/policies/device', child.uid, { installationId });
    assert.equal(res.status, 201);
    return installationId;
  }

  dbTest('accepts the current policy of the calling child', async () => {
    const family = await makeFamily();
    const policy = await publishPolicy(family);
    const installationId = await registerDevice(family.child);
    const res = await call('POST', '/api/v1/policies/ack', family.child.uid, {
      installationId,
      ...policy,
    });
    assert.equal(res.status, 200);
  });

  dbTest('rejects a policy that belongs to another child', async () => {
    const policy = await publishPolicy(await makeFamily());
    const { child } = await makeFamily();
    const installationId = await registerDevice(child);
    const res = await call('POST', '/api/v1/policies/ack', child.uid, {
      installationId,
      ...policy,
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'policy_not_found');
  });

  dbTest('rejects a version that does not match the policy', async () => {
    const family = await makeFamily();
    const policy = await publishPolicy(family);
    const installationId = await registerDevice(family.child);
    const res = await call('POST', '/api/v1/policies/ack', family.child.uid, {
      installationId,
      policyId: policy.policyId,
      version: policy.version + 100,
    });
    assert.equal(res.status, 404);
    const device = await pool.query<{ last_policy_version: number }>(
      `SELECT last_policy_version FROM child_devices WHERE installation_id = $1`,
      [installationId],
    );
    assert.equal(device.rows[0].last_policy_version, 0);
  });
});

describe('manual attendance', () => {
  dbTest('requires the child to be on the school roster', async () => {
    const { parent, child } = await makeFamily();
    const school = await pool.query<{ id: string }>(
      `INSERT INTO schools (name) VALUES ('Access Test') RETURNING id`,
    );
    const schoolId = school.rows[0].id;
    schoolIds.push(schoolId);
    const body = { childId: child.id, schoolId, event: 'check_in' };

    const res = await call('POST', '/api/v1/attendance/manual', parent.uid, body);
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'school_not_linked');

    await pool.query(
      `INSERT INTO school_roster (school_id, child_id, status) VALUES ($1, $2, 'approved')`,
      [schoolId, child.id],
    );
    const linked = await call('POST', '/api/v1/attendance/manual', parent.uid, body);
    assert.equal(linked.status, 201);
  });
});

describe('response headers', () => {
  it('sends a content security policy that only allows same-origin scripts', async () => {
    const res = await fetch(`${base}/school-admin/`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /(^|;)default-src 'self'(;|$)/);
    assert.match(csp, /(^|;)script-src 'self'(;|$)/);
  });
});
