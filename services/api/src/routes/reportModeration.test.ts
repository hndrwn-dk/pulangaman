import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { apiHarness, type TestUser } from '../testSupport/apiHarness.js';

process.env.FIREBASE_PROJECT_ID = '';

const api = apiHarness();
const token = (user: { uid: string }) => `dev:${user.uid}`;

async function report(user: TestUser): Promise<string> {
  const res = await api.call('POST', '/reports', token(user), { lat: 1, lng: 1 });
  assert.equal(res.status, 201);
  return res.body.id as string;
}

type Listed = { id: string; mine: boolean; status: string };
async function find(user: TestUser, id: string): Promise<Listed | undefined> {
  const res = await api.call('GET', '/reports', token(user));
  return (res.body.reports as Listed[]).find((r) => r.id === id);
}

const act = async (user: TestUser, id: string, action: string) =>
  (await api.call('POST', `/reports/${id}/${action}`, token(user), {})).status;

describe('community report moderation', () => {
  api.test('a parent removes only their own report', async () => {
    const [author, other] = [await api.makeUser(['parent']), await api.makeUser(['parent'])];
    const id = await report(author);
    assert.equal((await find(author, id))?.mine, true);
    assert.equal((await find(other, id))?.mine, false);

    assert.equal(await act(other, id, 'remove'), 403);
    assert.ok(await find(other, id));
    assert.equal(await act(author, id, 'remove'), 200);
    assert.equal(await find(author, id), undefined);
  });

  api.test('a school admin removes any report', async () => {
    const id = await report(await api.makeUser(['parent']));
    assert.equal(await act((await api.makeSchool()).admin, id, 'remove'), 200);
  });

  api.test('a report flagged by three people is no longer shown', async () => {
    const reader = await api.makeUser(['parent']);
    const id = await report(await api.makeUser(['parent']));
    for (let i = 0; i < 3; i += 1) {
      assert.ok(await find(reader, id));
      assert.equal(await act(await api.makeUser(['parent']), id, 'flag'), 204);
    }
    assert.equal(await find(reader, id), undefined);
  });

  api.test('flags from child accounts do not take a report down', async () => {
    const reader = await api.makeUser(['parent']);
    const id = await report(await api.makeUser(['parent']));
    for (let i = 0; i < 3; i += 1) {
      await act(await api.makeUser(['child']), id, 'flag');
    }
    assert.ok(await find(reader, id));
  });

  api.test('a confirmed report still expires', async () => {
    const parent = await api.makeUser(['parent']);
    const id = await report(parent);
    assert.equal(await act(parent, id, 'verify'), 200);
    assert.equal((await find(parent, id))?.status, 'verified');
    await api.query(
      `UPDATE community_reports SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    assert.equal(await find(parent, id), undefined);
  });
});
