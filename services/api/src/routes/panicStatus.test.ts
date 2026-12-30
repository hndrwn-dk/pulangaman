process.env.FIREBASE_PROJECT_ID = '';

import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { apiHarness, type TestFamily, type TestUser } from '../testSupport/apiHarness.js';

const api = apiHarness();
const as = (user: TestUser) => `dev:${user.uid}`;

type ActiveAlert = {
  alertId: string;
  childId: string;
  status: string;
  createdAt: string;
  location: { lat: number; lng: number } | null;
};

async function trigger(family: TestFamily, body: unknown): Promise<string> {
  const reply = await api.call('POST', '/panic/trigger', as(family.child), body);
  assert.equal(reply.status, 201);
  return reply.body.alertId as string;
}

async function activeAlerts(user: TestUser): Promise<ActiveAlert[]> {
  const reply = await api.call('GET', '/panic/active', as(user));
  assert.equal(reply.status, 200);
  return reply.body.alerts as ActiveAlert[];
}

async function finish(family: TestFamily, alertId: string): Promise<void> {
  const reply = await api.call('POST', `/panic/${alertId}/resolve`, as(family.parent), {});
  assert.equal(reply.status, 200);
}

describe('panic status', () => {
  api.test('a parent who opens the app later sees the active alert', async () => {
    const family = await api.makeFamily();
    assert.deepEqual(await activeAlerts(family.parent), []);

    const alertId = await trigger(family, { lat: -6.176, lng: 106.829 });
    const [alert, ...others] = await activeAlerts(family.parent);

    assert.equal(others.length, 0);
    assert.equal(alert.alertId, alertId);
    assert.equal(alert.childId, family.child.id);
    assert.equal(alert.status, 'active');
    assert.ok(Math.abs(Date.parse(alert.createdAt) - Date.now()) < 60_000);
    assert.ok(alert.location);
    assert.ok(Math.abs(alert.location.lat - -6.176) < 1e-6);
    assert.ok(Math.abs(alert.location.lng - 106.829) < 1e-6);

    await finish(family, alertId);
    assert.deepEqual(await activeAlerts(family.parent), []);
  });

  api.test('another parent does not see the alert', async () => {
    const family = await api.makeFamily();
    const other = await api.makeFamily();
    const alertId = await trigger(family, { lat: -6.176, lng: 106.829 });
    assert.deepEqual(await activeAlerts(other.parent), []);
    await finish(family, alertId);
  });

  api.test('the child can follow the alert until it is resolved', async () => {
    const family = await api.makeFamily();
    const status = async () => {
      const reply = await api.call('GET', '/panic/me/active', as(family.child));
      assert.equal(reply.status, 200);
      return reply.body;
    };

    const before = await status();
    assert.equal(before.active, false);
    assert.equal(before.alertId, null);

    const alertId = await trigger(family, { lat: -6.176, lng: 106.829 });
    const during = await status();
    assert.equal(during.active, true);
    assert.equal(during.alertId, alertId);
    assert.ok(during.createdAt);

    await api.call('POST', `/panic/${alertId}/ack`, as(family.parent), {});
    const answered = await status();
    assert.equal(answered.active, false);
    assert.equal(answered.waitingParent, true);

    await finish(family, alertId);
    assert.equal((await status()).resolved, true);
  });

  for (const [name, body] of [
    ['no position', {}],
    ['the placeholder position of older apps', { lat: -6.2, lng: 106.8 }],
  ] as const) {
    api.test(`an alert with ${name} is sent with an unknown location`, async () => {
      const family = await api.makeFamily();
      const alertId = await trigger(family, body);
      const [alert] = await activeAlerts(family.parent);
      assert.equal(alert.alertId, alertId);
      assert.equal(alert.location, null);
      await finish(family, alertId);
    });
  }

  api.test('half a position is rejected', async () => {
    const family = await api.makeFamily();
    const reply = await api.call('POST', '/panic/trigger', as(family.child), { lat: -6.176 });
    assert.equal(reply.status, 400);
  });
});
