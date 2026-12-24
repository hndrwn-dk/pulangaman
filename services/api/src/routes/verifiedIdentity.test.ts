import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe } from 'node:test';
import { apiHarness } from '../testSupport/apiHarness.js';
import { installFakeFirebase } from '../testSupport/fakeFirebase.js';

/** Identity rules with Firebase configured (dev tokens are covered elsewhere). */
process.env.FIREBASE_PROJECT_ID = 'test-project';

const firebase = installFakeFirebase();
const api = apiHarness();

const uid = () => `verified-${randomUUID()}`;
const invited = (res: { body: Record<string, unknown> }) =>
  (res.body.invites as Array<{ child_id: string }>).map((i) => i.child_id);

async function userPhone(id: string): Promise<string> {
  const rows = await api.query<{ phone: string }>(`SELECT phone FROM users WHERE id = $1`, [id]);
  return rows.rows[0].phone;
}

describe('child creation', () => {
  api.test('creates the Firebase user without a phone number', async () => {
    const parent = await api.makeUser(['parent']);
    const res = await api.call('POST', '/children', firebase.phoneToken(parent.uid, parent.phone), {
      name: 'New Child',
      phone: api.phone(),
    });
    api.track(res.body.id);
    assert.equal(res.status, 201);
    assert.equal(res.body.customToken, `custom:${String(res.body.firebaseUid)}`);
    const request = firebase.created.find((r) => r.uid === res.body.firebaseUid);
    assert.equal(request?.displayName, 'New Child');
    assert.equal(request?.phoneNumber, undefined);
  });
});

describe('session phone', () => {
  api.test('a new account needs a phone from its token', async () => {
    const res = await api.call('POST', '/auth/session', firebase.customToken(uid()), {
      name: 'New',
      phone: api.phone(),
      role: 'parent',
    });
    api.track(res.body.userId);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'phone_required');
  });

  api.test('uses the phone from a phone sign-in', async () => {
    const phone = api.phone();
    const res = await api.call('POST', '/auth/session', firebase.phoneToken(uid(), phone), {
      name: 'New',
      phone: api.phone(),
      role: 'parent',
    });
    api.track(res.body.userId);
    assert.equal(res.status, 201);
    assert.equal(await userPhone(String(res.body.userId)), phone);
  });

  api.test('ignores a phone claim that did not come from a phone sign-in', async () => {
    const token = firebase.customToken(uid(), api.phone());
    const res = await api.call('POST', '/auth/session', token, { name: 'New', role: 'parent' });
    api.track(res.body.userId);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'phone_required');
  });

  api.test('a child with a custom token signs in and keeps the stored phone', async () => {
    const { child } = await api.makeFamily();
    const res = await api.call('POST', '/auth/session', firebase.customToken(child.uid), {
      name: 'Child',
      phone: api.phone(),
      role: 'child',
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.userId, child.id);
    assert.equal(await userPhone(child.id), child.phone);
  });
});

describe('guardian invite by phone', () => {
  async function invite(phone: string) {
    const family = await api.makeFamily();
    const parentToken = firebase.phoneToken(family.parent.uid, family.parent.phone);
    const send = async () => {
      const res = await api.call('POST', '/guardians/invite', parentToken, {
        childId: family.child.id,
        guardianPhone: phone,
        guardianName: 'Guardian',
      });
      assert.equal(res.status, 201);
      api.track(res.body.guardianId);
    };
    await send();
    return { ...family, send };
  }

  const session = (token: string) =>
    api.call('POST', '/auth/session', token, { name: 'Guardian', role: 'guardian' });

  api.test('does not reach an account that only claims the number', async () => {
    const phone = api.phone();
    const other = await api.makeUser(['guardian'], phone);
    const token = firebase.customToken(other.uid);
    const { child } = await invite(phone);

    const list = await api.call('GET', '/guardians/invites', token);
    assert.deepEqual(invited(list), []);
    const res = await api.call('POST', '/guardians/accept', token, { childId: child.id });
    assert.equal(res.status, 403);
    assert.equal(await api.guardianStatus(other, child), undefined);
  });

  api.test('needs a phone sign-in to accept an invite already on the account', async () => {
    const family = await api.makeFamily();
    const other = await api.makeUser(['guardian']);
    await api.linkGuardian(other, family, 'invited');
    const token = firebase.customToken(other.uid);

    assert.deepEqual(invited(await api.call('GET', '/guardians/invites', token)), []);
    const res = await api.call('POST', '/guardians/accept', token, { childId: family.child.id });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'verified_phone_required');
    assert.equal(await api.guardianStatus(other, family.child), 'invited');
  });

  api.test('reaches an existing account that signed in with the number', async () => {
    const phone = api.phone();
    const guardian = await api.makeUser(['guardian'], phone);
    const token = firebase.phoneToken(guardian.uid, phone);
    const { child } = await invite(phone);

    assert.deepEqual(invited(await api.call('GET', '/guardians/invites', token)), [child.id]);
    const res = await api.call('POST', '/guardians/accept', token, { childId: child.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.guardian_id, guardian.id);
    assert.equal(await api.guardianStatus(guardian, child), 'active');
  });

  api.test('survives a new session of an existing account', async () => {
    const phone = api.phone();
    // The stored number is stale, so only the token ties the account to the invite.
    const guardian = await api.makeUser(['guardian']);
    const token = firebase.phoneToken(guardian.uid, phone);
    const { child } = await invite(phone);

    const res = await session(token);
    assert.equal(res.status, 201);
    assert.equal(res.body.userId, guardian.id);
    const accepted = await api.call('POST', '/guardians/accept', token, { childId: child.id });
    assert.equal(accepted.status, 200);
  });

  api.test('reaches someone who registers after the invite', async () => {
    const phone = api.phone();
    const { child } = await invite(phone);
    const token = firebase.phoneToken(uid(), phone);
    const res = await session(token);
    api.track(res.body.userId);
    assert.equal(res.status, 201);
    const accepted = await api.call('POST', '/guardians/accept', token, { childId: child.id });
    assert.equal(accepted.status, 200);
  });

  api.test('keeps an active guardian active when the number is invited again', async () => {
    const phone = api.phone();
    const guardian = await api.makeUser(['guardian'], phone);
    const token = firebase.phoneToken(guardian.uid, phone);
    const { child, send } = await invite(phone);
    await api.call('POST', '/guardians/accept', token, { childId: child.id });

    await send();
    assert.equal((await session(token)).status, 201);
    assert.equal(await api.guardianStatus(guardian, child), 'active');
  });
});
