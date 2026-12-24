import assert from 'node:assert/strict';
import { afterEach, describe, mock } from 'node:test';
import { apiHarness, type TestFamily, type TestUser } from '../testSupport/apiHarness.js';
import { liveClients, type LiveClient } from '../testSupport/liveClient.js';

process.env.FIREBASE_PROJECT_ID = '';

const trips = () => import('../services/tripService.js');

const api = apiHarness();
const { connect, closeAll } = liveClients(api.wsUrl);
const token = (user: { uid: string }) => `dev:${user.uid}`;

afterEach(() => {
  closeAll();
  mock.restoreAll();
});

const link = (parent: TestUser, child: TestUser) =>
  api.query(`INSERT INTO parent_children (parent_id, child_id) VALUES ($1, $2)`, [
    parent.id,
    child.id,
  ]);

const removeLink = ({ parent, child }: TestFamily) =>
  api.query(`DELETE FROM parent_children WHERE parent_id = $1 AND child_id = $2`, [
    parent.id,
    child.id,
  ]);

async function unlink({ parent, child }: TestFamily): Promise<void> {
  const res = await api.call('DELETE', `/children/${child.id}`, token(parent));
  assert.equal(res.status, 200);
}

async function makeZone(child: TestUser, lng: number): Promise<string> {
  const rows = await api.query<{ id: string }>(
    `INSERT INTO zones (child_id, type, center, radius_m)
     VALUES ($1, 'custom', ST_SetSRID(ST_MakePoint($2, 0), 4326)::geography, 100)
     RETURNING id`,
    [child.id, lng],
  );
  return rows.rows[0].id;
}

/** From (0, 0) to (0, 0.02), about 2.2 km. */
async function makeTrip(
  { parent, child }: TestFamily,
  status: 'planned' | 'active' = 'active',
): Promise<string> {
  const rows = await api.query<{ id: string }>(
    `INSERT INTO safe_trips
       (child_id, parent_id, from_zone_id, to_zone_id, status, created_by)
     VALUES ($1, $2, $3, $4, $5, 'parent') RETURNING id`,
    [child.id, parent.id, await makeZone(child, 0), await makeZone(child, 0.02), status],
  );
  return rows.rows[0].id;
}

async function moveTo(child: TestUser, lng: number): Promise<void> {
  const { updateTripFromLocation } = await trips();
  await updateTripFromLocation({ childId: child.id, lat: 0, lng });
}

async function statusOf(tripId: string): Promise<string> {
  const rows = await api.query<{ status: string }>(
    `SELECT status FROM safe_trips WHERE id = $1`,
    [tripId],
  );
  return rows.rows[0].status;
}

async function listen(user: TestUser, room: string): Promise<LiveClient> {
  const live = await connect(token(user));
  assert.equal((await live.ask(room)).event, 'subscribed');
  return live;
}

/** Trip events received so far. */
async function tripEvents(live: LiveClient): Promise<string[]> {
  // Frames arrive in order, so the answer to this comes after earlier events.
  await live.ask(`fence-${Math.random()}`);
  return live.frames.map((f) => f.event).filter((event) => event.startsWith('parent:trip_'));
}

/** Records which users a push was attempted for. */
function trackPushes(): string[] {
  const pushed: string[] = [];
  mock.method(console, 'info', (label: unknown, detail?: { userId?: string }) => {
    if (String(label).startsWith('fcm_') && detail?.userId) pushed.push(detail.userId);
  });
  return pushed;
}

/** Runs an action right before the first pool query that contains the text. */
async function beforeQuery(text: string, action: () => Promise<unknown>): Promise<void> {
  const { pool } = await import('../db/pool.js');
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  let done = false;
  mock.method(pool, 'query', async (...args: unknown[]) => {
    if (!done && String(args[0]).includes(text)) {
      done = true;
      await action();
    }
    return query(...args);
  });
}

describe('trips when a parent unlinks a child', () => {
  for (const status of ['planned', 'active'] as const) {
    api.test(`the ${status} trip of that parent is cancelled`, async () => {
      const family = await api.makeFamily();
      const tripId = await makeTrip(family, status);
      await unlink(family);
      assert.equal(await statusOf(tripId), 'cancelled');
      const audit = await api.query(
        `SELECT 1 FROM audit_events
         WHERE action = 'trip.cancelled' AND actor_id = $1 AND subject_child_id = $2`,
        [family.parent.id, family.child.id],
      );
      assert.equal(audit.rowCount, 1);
    });
  }

  api.test('the child is told and the parent gets no further events', async () => {
    const family = await api.makeFamily();
    await makeTrip(family);
    const childLive = await listen(family.child, `child:${family.child.id}`);
    const parentLive = await listen(family.parent, `parent:${family.parent.id}`);
    const pushed = trackPushes();
    await unlink(family);
    await moveTo(family.child, 0.01);
    await moveTo(family.child, 0.02);
    assert.deepEqual(await tripEvents(parentLive), []);
    assert.deepEqual(pushed, []);
    assert.deepEqual(await tripEvents(childLive), ['parent:trip_cancelled']);
  });

  api.test('a trip of another parent keeps working', async () => {
    const family = await api.makeFamily();
    const other = await api.makeUser(['parent']);
    const tripId = await makeTrip({ parent: other, child: family.child });
    const otherLive = await listen(other, `parent:${other.id}`);
    const pushed = trackPushes();
    await unlink(family);
    assert.equal(await statusOf(tripId), 'active');
    await link(other, family.child);
    await moveTo(family.child, 0.01);
    await moveTo(family.child, 0.02);
    assert.equal(await statusOf(tripId), 'arrived');
    assert.deepEqual(await tripEvents(otherLive), [
      'parent:trip_progress',
      'parent:trip_arrived',
    ]);
    assert.deepEqual(pushed, [other.id]);
  });

  api.test('trips for other children and past trips stay as they are', async () => {
    const family = await api.makeFamily();
    const sibling = await api.makeUser(['child']);
    await link(family.parent, sibling);
    const siblingTrip = await makeTrip({ parent: family.parent, child: sibling });
    const pastTrip = await makeTrip(family);
    await moveTo(family.child, 0.02);
    await unlink(family);
    assert.equal(await statusOf(siblingTrip), 'active');
    assert.equal(await statusOf(pastTrip), 'arrived');
  });
});

describe('trips whose parent is no longer linked', () => {
  api.test('events and pushes go to the child only', async () => {
    const family = await api.makeFamily();
    const tripId = await makeTrip(family, 'planned');
    const childLive = await listen(family.child, `child:${family.child.id}`);
    const parentLive = await listen(family.parent, `parent:${family.parent.id}`);
    await removeLink(family);
    const pushed = trackPushes();
    const started = await api.call('POST', `/trips/${tripId}/start`, token(family.child));
    assert.equal(started.status, 200);
    await moveTo(family.child, 0.01);
    await moveTo(family.child, 0.02);
    assert.deepEqual(await tripEvents(childLive), [
      'parent:trip_started',
      'parent:trip_progress',
      'parent:trip_arrived',
    ]);
    assert.deepEqual(await tripEvents(parentLive), []);
    assert.deepEqual(pushed, []);
  });

  api.test('the trip cannot be read or changed by that parent', async () => {
    const family = await api.makeFamily();
    const tripId = await makeTrip(family);
    await removeLink(family);
    const auth = token(family.parent);
    const read = await api.call('GET', `/trips/active?childId=${family.child.id}`, auth);
    assert.equal(read.status, 403);
    for (const action of ['start', 'arrive', 'cancel']) {
      assert.equal((await api.call('POST', `/trips/${tripId}/${action}`, auth)).status, 403);
    }
    assert.equal(await statusOf(tripId), 'active');
  });
});

describe('trip changes that overlap each other', () => {
  api.test('no trip is created once the link is gone', async () => {
    const family = await api.makeFamily();
    const fromZoneId = await makeZone(family.child, 0);
    const toZoneId = await makeZone(family.child, 0.02);
    await beforeQuery('INSERT INTO safe_trips', () => unlink(family));
    const res = await api.call('POST', '/trips', token(family.child), { fromZoneId, toZoneId });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'parent_link_required');
    const rows = await api.query(`SELECT 1 FROM safe_trips WHERE child_id = $1`, [
      family.child.id,
    ]);
    assert.equal(rows.rowCount, 0);
  });

  api.test('a cancelled trip is not started again', async () => {
    const family = await api.makeFamily();
    const tripId = await makeTrip(family, 'planned');
    await beforeQuery(`SET status = 'active'`, () => unlink(family));
    const res = await api.call('POST', `/trips/${tripId}/start`, token(family.child));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'not_startable');
    assert.equal(await statusOf(tripId), 'cancelled');
  });

  api.test('no progress is sent for a cancelled trip', async () => {
    const family = await api.makeFamily();
    await makeTrip(family);
    const childLive = await listen(family.child, `child:${family.child.id}`);
    await beforeQuery('SET progress = $2', () => unlink(family));
    await moveTo(family.child, 0.01);
    assert.deepEqual(await tripEvents(childLive), ['parent:trip_cancelled']);
  });

  api.test('an arrived trip is not cancelled', async () => {
    const family = await api.makeFamily();
    const tripId = await makeTrip(family);
    await beforeQuery(`SET status = 'cancelled'`, () => moveTo(family.child, 0.02));
    const res = await api.call('POST', `/trips/${tripId}/cancel`, token(family.parent));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'not_cancellable');
    assert.equal(await statusOf(tripId), 'arrived');
  });
});
