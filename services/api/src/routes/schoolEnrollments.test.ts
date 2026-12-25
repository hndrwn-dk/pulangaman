import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { apiHarness, type TestFamily, type TestUser } from '../testSupport/apiHarness.js';

process.env.FIREBASE_PROJECT_ID = '';

const api = apiHarness();
const token = (user: { uid: string }) => `dev:${user.uid}`;
type School = { id: string; admin: TestUser };

const request = (school: School, childId: string, grade?: number) =>
  api.call('POST', `/schools/${school.id}/roster`, token(school.admin), { childId, grade });

async function entries(user: TestUser) {
  const res = await api.call('GET', '/school-enrollments', token(user));
  assert.equal(res.status, 200);
  return res.body.enrollments as Array<Record<string, unknown>>;
}

const entryFor = async (user: TestUser, school: School) =>
  (await entries(user)).find((e) => e.schoolId === school.id);

const act = (user: TestUser, id: unknown, action: 'approve' | 'decline' | 'leave') =>
  api.call('POST', `/school-enrollments/${String(id)}/${action}`, token(user));

async function rosterIds(school: School) {
  const res = await api.call('GET', `/schools/${school.id}/roster`, token(school.admin));
  assert.equal(res.status, 200);
  return (res.body.roster as Array<{ child_id: string }>).map((r) => r.child_id);
}

async function schoolOf(child: TestUser): Promise<string | null> {
  const rows = await api.query<{ school_id: string | null }>(
    `SELECT school_id FROM child_profiles WHERE user_id = $1`,
    [child.id],
  );
  return rows.rows[0].school_id;
}

async function enrol(school: School, family: TestFamily) {
  await request(school, family.child.id);
  const entry = await entryFor(family.parent, school);
  assert.equal((await act(family.parent, entry?.id, 'approve')).status, 200);
  return entry?.id;
}

const age = (school: School, child: TestUser, days: number) =>
  api.query(
    `UPDATE school_roster
     SET requested_at = requested_at - $3::int * interval '1 day',
         decided_at = decided_at - $3::int * interval '1 day'
     WHERE school_id = $1 AND child_id = $2`,
    [school.id, child.id, days],
  );

describe('school enrolment requests', () => {
  api.test('stay pending until the parent approves', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool('SD Uji');
    assert.equal((await request(school, family.child.id, 4)).status, 202);

    assert.deepEqual(await rosterIds(school), []);
    assert.equal(await schoolOf(family.child), null);
    const attendance = { childId: family.child.id, schoolId: school.id, event: 'check_in' };
    const early = await api.call('POST', '/attendance/manual', token(family.parent), attendance);
    assert.equal(early.status, 403);

    const entry = await entryFor(family.parent, school);
    assert.equal(entry?.status, 'pending');
    assert.equal(entry?.schoolName, 'SD Uji');
    assert.equal(entry?.childId, family.child.id);
    assert.equal(entry?.grade, 4);

    assert.equal((await act(family.parent, entry?.id, 'approve')).status, 200);
    assert.deepEqual(await rosterIds(school), [family.child.id]);
    assert.equal(await schoolOf(family.child), school.id);
    assert.equal((await entryFor(family.parent, school))?.status, 'approved');
    const later = await api.call('POST', '/attendance/manual', token(family.parent), attendance);
    assert.equal(later.status, 201);
  });

  api.test('answer the same for unknown ids, adults and children without a parent', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    const loose = await api.makeUser(['child']);
    const known = await request(school, family.child.id);
    for (const id of [randomUUID(), family.parent.id, loose.id]) {
      const res = await request(school, id);
      assert.equal(res.status, known.status);
      assert.deepEqual(Object.keys(res.body), Object.keys(known.body));
      assert.equal(res.body.status, known.body.status);
    }
    const rows = await api.query(`SELECT child_id FROM school_roster WHERE school_id = $1`, [
      school.id,
    ]);
    assert.deepEqual(rows.rows, [{ child_id: family.child.id }]);
  });

  api.test('notify the parent once', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool('SD Notif');
    await api.query(
      `INSERT INTO devices (user_id, fcm_token, platform) VALUES ($1, $2, 'android')`,
      [family.parent.id, `token-${family.parent.id}`],
    );
    const info = mock.method(console, 'info', () => undefined);
    try {
      await request(school, family.child.id);
      await request(school, family.child.id);
      await sleep(300);
      const sent = info.mock.calls
        .map((c) => c.arguments as unknown as [string, Record<string, unknown>])
        .filter(([name, data]) => name === 'fcm_console_stub' && data.userId === family.parent.id);
      assert.equal(sent.length, 1);
      assert.match(JSON.stringify(sent[0][1].notification), /SD Notif/);
      assert.equal((sent[0][1].data as Record<string, string>).type, 'school_enrollment');
    } finally {
      info.mock.restore();
    }
  });

  api.test('expire after 14 days and can be sent again', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    await request(school, family.child.id);
    const id = (await entryFor(family.parent, school))?.id;
    await age(school, family.child, 15);

    assert.equal(await entryFor(family.parent, school), undefined);
    assert.equal((await act(family.parent, id, 'approve')).status, 404);
    await request(school, family.child.id);
    assert.equal((await entryFor(family.parent, school))?.status, 'pending');
  });

  api.test('a declined school waits a day before it can ask again', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    await request(school, family.child.id);
    const id = (await entryFor(family.parent, school))?.id;
    assert.equal((await act(family.parent, id, 'decline')).status, 200);

    assert.equal((await request(school, family.child.id)).status, 202);
    assert.equal(await entryFor(family.parent, school), undefined);
    assert.equal((await act(family.parent, id, 'approve')).status, 404);
    await age(school, family.child, 2);
    await request(school, family.child.id);
    assert.equal((await entryFor(family.parent, school))?.status, 'pending');
  });
});

describe('school enrolment decisions', () => {
  api.test('belong to the primary parent only', async () => {
    const family = await api.makeFamily();
    const other = await api.makeFamily();
    const school = await api.makeSchool();
    const coParent = await api.makeUser(['guardian']);
    await api.linkGuardian(coParent, family);
    await api.query(
      `UPDATE child_approved_guardians SET access_level = 'co_parent' WHERE guardian_id = $1`,
      [coParent.id],
    );
    await request(school, family.child.id);
    const id = (await entryFor(family.parent, school))?.id;

    for (const user of [coParent, other.parent, family.child, school.admin]) {
      assert.deepEqual(await entries(user), []);
      for (const action of ['approve', 'decline', 'leave'] as const) {
        const res = await act(user, id, action);
        assert.equal(res.status, 404);
        assert.equal(res.body.error, 'enrollment_not_found');
      }
    }
    assert.equal((await entryFor(family.parent, school))?.status, 'pending');
  });

  api.test('a second request keeps the current school until it is approved', async () => {
    const family = await api.makeFamily();
    const first = await api.makeSchool('First');
    const second = await api.makeSchool('Second');
    await enrol(first, family);
    await request(second, family.child.id);
    assert.equal(await schoolOf(family.child), first.id);
    assert.deepEqual(await rosterIds(first), [family.child.id]);

    const entry = await entryFor(family.parent, second);
    assert.equal((await act(family.parent, entry?.id, 'approve')).status, 200);
    assert.equal(await schoolOf(family.child), second.id);
    assert.deepEqual(await rosterIds(first), []);
    assert.deepEqual(await rosterIds(second), [family.child.id]);
  });

  api.test('leaving takes the child off the roster and clears the school', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    const id = await enrol(school, family);
    assert.equal((await act(family.parent, id, 'leave')).status, 200);
    assert.deepEqual(await rosterIds(school), []);
    assert.equal(await schoolOf(family.child), null);
    assert.deepEqual(await entries(family.parent), []);
  });

  api.test('a repeated roster request does not undo an approval', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    await enrol(school, family);
    await age(school, family.child, 30);
    assert.equal((await request(school, family.child.id, 6)).status, 202);
    const entry = await entryFor(family.parent, school);
    assert.equal(entry?.status, 'approved');
    assert.equal(entry?.grade, 6);
  });

  api.test('unlinking the child ends its enrolments', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    const pending = await api.makeSchool();
    await enrol(school, family);
    await request(pending, family.child.id);
    const res = await api.call('DELETE', `/children/${family.child.id}`, token(family.parent));
    assert.equal(res.status, 200);
    assert.deepEqual(await rosterIds(school), []);
    assert.equal(await schoolOf(family.child), null);
    const left = await api.query(`SELECT 1 FROM school_roster WHERE child_id = $1`, [
      family.child.id,
    ]);
    assert.equal(left.rowCount, 0);
  });
});

describe('school panic notice', () => {
  api.test('names only children on the approved roster', async () => {
    const family = await api.makeFamily();
    const school = await api.makeSchool();
    const notify = () =>
      api.call('POST', `/schools/${school.id}/notify-panic`, token(school.admin), {
        childId: family.child.id,
      });
    await request(school, family.child.id);
    const early = await notify();
    assert.equal(early.status, 403);
    assert.equal(early.body.error, 'child_not_on_roster');
    const id = (await entryFor(family.parent, school))?.id;
    await act(family.parent, id, 'approve');
    assert.equal((await notify()).status, 200);
  });
});
