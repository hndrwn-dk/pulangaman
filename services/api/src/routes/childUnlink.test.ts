import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { apiHarness, type TestFamily } from '../testSupport/apiHarness.js';

process.env.FIREBASE_PROJECT_ID = '';

const api = apiHarness();
const token = (user: { uid: string }) => `dev:${user.uid}`;

async function inviteCode(family: TestFamily, body: Record<string, unknown>) {
  const res = await api.call('POST', '/guardian-invites', token(family.parent), body);
  assert.equal(res.status, 201);
  return { id: String(res.body.id), code: String(res.body.code) };
}

async function inviteStatus(id: string): Promise<string> {
  const rows = await api.query<{ status: string }>(
    `SELECT status::text AS status FROM guardian_invites WHERE id = $1`,
    [id],
  );
  return rows.rows[0].status;
}

const removeParentLink = (family: TestFamily) =>
  api.query(`DELETE FROM parent_children WHERE child_id = $1`, [family.child.id]);

describe('child unlink', () => {
  api.test('revokes guardian links and pending codes for that child only', async () => {
    const family = await api.makeFamily();
    const sibling = await api.makeUser(['child']);
    await api.query(`INSERT INTO parent_children (parent_id, child_id) VALUES ($1, $2)`, [
      family.parent.id,
      sibling.id,
    ]);
    const active = await api.makeUser(['guardian']);
    const invited = await api.makeUser(['guardian']);
    await api.linkGuardian(active, family);
    await api.linkGuardian(active, { parent: family.parent, child: sibling });
    await api.linkGuardian(invited, family, 'invited');
    const code = await inviteCode(family, { childId: family.child.id });
    const siblingCode = await inviteCode(family, { childId: sibling.id });

    const res = await api.call('DELETE', `/children/${family.child.id}`, token(family.parent));
    assert.equal(res.status, 200);
    assert.equal(await api.guardianStatus(active, family.child), 'revoked');
    assert.equal(await api.guardianStatus(invited, family.child), 'revoked');
    assert.equal(await inviteStatus(code.id), 'revoked');
    assert.equal(await api.guardianStatus(active, sibling), 'active');
    assert.equal(await inviteStatus(siblingCode.id), 'pending');
  });
});

describe('guardian invites after the inviter loses the child', () => {
  api.test('a code for the child cannot be redeemed', async () => {
    const family = await api.makeFamily();
    const guardian = await api.makeUser([]);
    const { code } = await inviteCode(family, { childId: family.child.id });
    await removeParentLink(family);

    const res = await api.call('POST', '/guardian-invites/redeem', token(guardian), { code });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'invite_not_found_or_used');
    assert.equal(await api.guardianStatus(guardian, family.child), undefined);
    assert.deepEqual(await api.rolesOf(guardian), []);
  });

  api.test('a phone invite is hidden and cannot be accepted', async () => {
    const family = await api.makeFamily();
    const guardian = await api.makeUser(['guardian']);
    await api.linkGuardian(guardian, family, 'invited');
    await removeParentLink(family);

    const list = await api.call('GET', '/guardians/invites', token(guardian));
    assert.deepEqual(list.body.invites, []);
    const res = await api.call('POST', '/guardians/accept', token(guardian), {
      childId: family.child.id,
    });
    assert.equal(res.status, 404);
    assert.equal(await api.guardianStatus(guardian, family.child), 'invited');
  });

  api.test('codes still work while the inviter has the child', async () => {
    const family = await api.makeFamily();
    for (const scope of [{ childId: family.child.id }, { allChildren: true }]) {
      const guardian = await api.makeUser([]);
      const { code } = await inviteCode(family, scope);
      const res = await api.call('POST', '/guardian-invites/redeem', token(guardian), { code });
      assert.equal(res.status, 201);
      assert.equal(await api.guardianStatus(guardian, family.child), 'active');
    }
  });
});
