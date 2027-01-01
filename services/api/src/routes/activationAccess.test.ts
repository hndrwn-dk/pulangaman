import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { apiHarness, type TestFamily, type TestUser } from '../testSupport/apiHarness.js';

process.env.FIREBASE_PROJECT_ID = '';

const api = apiHarness();
const token = (user: { uid: string }) => `dev:${user.uid}`;
const PATH = '/emergency-meeting-points';

async function coParentOf(...families: TestFamily[]): Promise<TestUser> {
  const guardian = await api.makeUser(['guardian']);
  for (const family of families) {
    await api.linkGuardian(guardian, family);
    await api.query(
      `UPDATE child_approved_guardians SET access_level = 'co_parent'
       WHERE guardian_id = $1 AND child_id = $2`,
      [guardian.id, family.child.id],
    );
  }
  return guardian;
}

async function addPoint({ parent, child }: TestFamily, owner = parent): Promise<void> {
  const res = await api.call('POST', PATH, token(owner), {
    childId: child.id,
    name: 'Gate',
    lat: 1,
    lng: 1,
  });
  assert.equal(res.status, 201);
}

async function activatedChildIds(user: TestUser): Promise<string[] | null> {
  const res = await api.call('GET', `${PATH}/activation`, token(user));
  assert.equal(res.status, 200);
  const activation = res.body.activation as { children: { childId: string }[] } | null;
  return activation && activation.children.map((c) => c.childId).sort();
}

describe('open emergency activation', () => {
  api.test('lists only children the user still manages', async () => {
    const [kept, ended] = [await api.makeFamily(), await api.makeFamily()];
    const guardian = await coParentOf(kept, ended);
    await addPoint(kept);
    await addPoint(ended);
    assert.equal((await api.call('POST', `${PATH}/activate`, token(guardian), {})).status, 201);
    assert.deepEqual(await activatedChildIds(guardian), [kept.child.id, ended.child.id].sort());

    const revoked = await api.call('POST', '/guardians/revoke', token(ended.parent), {
      childId: ended.child.id,
      guardianId: guardian.id,
    });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await activatedChildIds(guardian), [kept.child.id]);
  });

  api.test('ends for a parent once no child is left', async () => {
    const family = await api.makeFamily();
    await addPoint(family);
    assert.equal(
      (await api.call('POST', `${PATH}/activate`, token(family.parent), {})).status,
      201,
    );
    assert.equal(
      (await api.call('DELETE', `/children/${family.child.id}`, token(family.parent))).status,
      200,
    );
    assert.equal(await activatedChildIds(family.parent), null);
  });

  api.test('clearing all points leaves children no longer managed alone', async () => {
    const family = await api.makeFamily();
    const guardian = await coParentOf(family);
    await addPoint(family, guardian);
    await api.query(
      `UPDATE child_approved_guardians SET status = 'revoked' WHERE guardian_id = $1`,
      [guardian.id],
    );
    const res = await api.call('DELETE', `${PATH}/clear-all`, token(guardian));
    assert.equal(res.body.deleted, 0);
  });
});
