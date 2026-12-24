import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, it } from 'node:test';
import type pg from 'pg';

/**
 * Runs the real app and WebSocket server against a migrated Postgres for
 * route-level tests. Tests skip when no database is reachable. Set the
 * environment (for example FIREBASE_PROJECT_ID) before calling this.
 */
export type Reply = { status: number; body: Record<string, unknown> };
export type TestUser = { id: string; uid: string; phone: string };
export type TestFamily = { parent: TestUser; child: TestUser };

export function apiHarness() {
  let pool: pg.Pool;
  let server: Server | undefined;
  let base = '';
  let unavailable: string | false = false;
  const userIds: string[] = [];
  const schoolIds: string[] = [];
  const run = randomUUID().slice(0, 8);

  before(async () => {
    ({ pool } = await import('../db/pool.js'));
    const { createApp } = await import('../app.js');
    const { attachWebSocketServer } = await import('../ws/server.js');
    try {
      await pool.query('SELECT 1 FROM child_devices LIMIT 1');
    } catch (error) {
      unavailable = `database unavailable (${String((error as { code?: string }).code ?? error)})`;
    }
    server = createServer(createApp());
    attachWebSocketServer(server);
    server.listen(0, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (!unavailable) {
      await pool.query(
        `DELETE FROM audit_events
         WHERE actor_id = ANY($1::uuid[]) OR subject_child_id = ANY($1::uuid[])`,
        [userIds],
      );
      await pool.query(`DELETE FROM schools WHERE id = ANY($1::uuid[])`, [schoolIds]);
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    }
    // Without Redis the client retries forever and keeps the process alive.
    const { getRedis } = await import('../redis/client.js');
    getRedis().disconnect();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    await pool.end();
  });

  const phone = () => `+999${randomUUID().replace(/\D/g, '').padEnd(11, '7').slice(0, 11)}`;

  async function makeUser(roles: string[], userPhone = phone()): Promise<TestUser> {
    const id = randomUUID();
    const uid = `harness-${run}-${id}`;
    await pool.query(
      `INSERT INTO users (id, firebase_uid, phone, name) VALUES ($1, $2, $3, 'Harness')`,
      [id, uid, userPhone],
    );
    userIds.push(id);
    for (const role of roles) {
      await pool.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, $2)`, [id, role]);
    }
    if (roles.includes('child')) {
      await pool.query(`INSERT INTO child_profiles (user_id) VALUES ($1)`, [id]);
    }
    return { id, uid, phone: userPhone };
  }

  return {
    phone,
    makeUser,

    query: <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
      pool.query<T>(sql, params),

    wsUrl: (token: string) => `ws://${base}/ws?token=${encodeURIComponent(token)}`,

    /** Registers a row created through the API for cleanup. */
    track(id: unknown): void {
      if (typeof id === 'string') userIds.push(id);
    },

    async call(method: string, path: string, token: string, body?: unknown): Promise<Reply> {
      const res = await fetch(`http://${base}/api/v1${path}`, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return {
        status: res.status,
        body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
      };
    },

    async makeFamily(): Promise<TestFamily> {
      const parent = await makeUser(['parent']);
      const child = await makeUser(['child']);
      await pool.query(`INSERT INTO parent_children (parent_id, child_id) VALUES ($1, $2)`, [
        parent.id,
        child.id,
      ]);
      return { parent, child };
    },

    /** A school with a panic contact and the admin who runs it. */
    async makeSchool(name = 'Harness School'): Promise<{ id: string; admin: TestUser }> {
      const admin = await makeUser(['parent', 'school_admin']);
      const school = await pool.query<{ id: string }>(
        `INSERT INTO schools (name, panic_contact_phone) VALUES ($1, '+99900000000')
         RETURNING id`,
        [name],
      );
      const id = school.rows[0].id;
      schoolIds.push(id);
      await pool.query(`INSERT INTO school_admins (school_id, user_id) VALUES ($1, $2)`, [
        id,
        admin.id,
      ]);
      return { id, admin };
    },

    async linkGuardian(guardian: TestUser, family: TestFamily, status = 'active'): Promise<void> {
      await pool.query(
        `INSERT INTO child_approved_guardians
           (child_id, guardian_id, approved_by_parent_id, status)
         VALUES ($1, $2, $3, $4)`,
        [family.child.id, guardian.id, family.parent.id, status],
      );
    },

    async guardianStatus(guardian: TestUser, child: TestUser): Promise<string | undefined> {
      const rows = await pool.query<{ status: string }>(
        `SELECT status::text AS status FROM child_approved_guardians
         WHERE guardian_id = $1 AND child_id = $2`,
        [guardian.id, child.id],
      );
      return rows.rows[0]?.status;
    },

    async rolesOf(user: TestUser): Promise<string[]> {
      const rows = await pool.query<{ role: string }>(
        `SELECT role::text AS role FROM user_roles WHERE user_id = $1`,
        [user.id],
      );
      return rows.rows.map((r) => r.role).sort();
    },

    test(name: string, fn: () => Promise<void>): void {
      it(name, { timeout: 20_000 }, async (t) => {
        if (unavailable) {
          t.skip(unavailable);
          return;
        }
        await fn();
      });
    },
  };
}
