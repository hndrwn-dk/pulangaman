import assert from 'node:assert/strict';
import { afterEach, describe, mock } from 'node:test';
import { WebSocket } from 'ws';
import { apiHarness, type TestUser } from '../testSupport/apiHarness.js';
import { installFakeFirebase } from '../testSupport/fakeFirebase.js';

process.env.FIREBASE_PROJECT_ID = 'test-project';

const firebase = installFakeFirebase();
const api = apiHarness();
const open: WebSocket[] = [];

type Frame = { event: string; payload: { room?: string; [key: string]: unknown } };

afterEach(() => {
  for (const socket of open.splice(0)) socket.terminate();
  mock.restoreAll();
});

const tokenFor = (user: TestUser) => firebase.phoneToken(user.uid, user.phone);
const room = (child: TestUser) => `child:${child.id}`;

class LiveClient {
  readonly frames: Frame[] = [];
  readonly closed: Promise<number>;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly socket: WebSocket) {
    socket.on('message', (raw) => {
      this.frames.push(JSON.parse(String(raw)) as Frame);
      for (const wake of this.waiters) wake();
    });
    this.closed = new Promise((resolve) => socket.on('close', (code) => resolve(code)));
  }

  waitFor(match: (frame: Frame) => boolean): Promise<Frame> {
    return new Promise((resolve) => {
      const check = () => {
        const found = this.frames.find(match);
        if (!found) return;
        this.waiters.delete(check);
        resolve(found);
      };
      this.waiters.add(check);
      check();
    });
  }

  ask(roomName: string): Promise<Frame> {
    this.socket.send(JSON.stringify({ action: 'subscribe', room: roomName }));
    return this.waitFor(
      (f) => (f.event === 'subscribed' || f.event === 'error') && f.payload.room === roomName,
    );
  }

  /** True when a broadcast to the room reaches this client. */
  async receives(roomName: string): Promise<boolean> {
    const { broadcastToRoom } = await import('./server.js');
    const probe = `probe-${Math.random()}`;
    broadcastToRoom(roomName, probe, {});
    // Frames arrive in order, so this answer comes after any probe.
    const fence = `fence-${Math.random()}`;
    await this.ask(fence);
    return this.frames.some((f) => f.event === probe);
  }
}

async function connect(token: string): Promise<LiveClient> {
  const socket = new WebSocket(api.wsUrl(token));
  open.push(socket);
  const client = new LiveClient(socket);
  await client.waitFor((f) => f.event === 'connected');
  return client;
}

async function watch(user: TestUser, child: TestUser): Promise<LiveClient> {
  const client = await connect(tokenFor(user));
  assert.equal((await client.ask(room(child))).event, 'subscribed');
  assert.equal(await client.receives(room(child)), true);
  return client;
}

async function familyWithGuardian() {
  const family = await api.makeFamily();
  const guardian = await api.makeUser(['guardian']);
  await api.linkGuardian(guardian, family);
  return { ...family, guardian };
}

describe('live subscriptions follow access', () => {
  api.test('guardian revoke ends only that guardian subscription', async () => {
    const { parent, child, guardian } = await familyWithGuardian();
    const live = await watch(guardian, child);
    const parentLive = await watch(parent, child);

    const res = await api.call('POST', '/guardians/revoke', tokenFor(parent), {
      childId: child.id,
      guardianId: guardian.id,
    });
    assert.equal(res.status, 200);
    assert.equal(await live.receives(room(child)), false);
    assert.ok(live.frames.some((f) => f.event === 'unsubscribed' && f.payload.room === room(child)));
    assert.equal(await parentLive.receives(room(child)), true);
  });

  api.test('guardian leave ends the subscription', async () => {
    const { child, guardian } = await familyWithGuardian();
    const live = await watch(guardian, child);
    const res = await api.call('POST', '/guardians/leave', tokenFor(guardian), {
      childId: child.id,
    });
    assert.equal(res.status, 200);
    assert.equal(await live.receives(room(child)), false);
  });

  api.test('child unlink ends parent and guardian subscriptions', async () => {
    const { parent, child, guardian } = await familyWithGuardian();
    const parentLive = await watch(parent, child);
    const guardianLive = await watch(guardian, child);
    const res = await api.call('DELETE', `/children/${child.id}`, tokenFor(parent));
    assert.equal(res.status, 200);
    assert.equal(await parentLive.receives(room(child)), false);
    assert.equal(await guardianLive.receives(room(child)), false);
  });

  api.test('deleting child data ends every subscription', async () => {
    const { parent, child, guardian } = await familyWithGuardian();
    const guardianLive = await watch(guardian, child);
    const childLive = await watch(child, child);
    const res = await api.call('DELETE', `/children/${child.id}/data`, tokenFor(parent));
    assert.equal(res.status, 204);
    assert.equal(await guardianLive.receives(room(child)), false);
    assert.equal(await childLive.receives(room(child)), false);
  });

  api.test('deleting an account ends its subscriptions', async () => {
    const { child, guardian } = await familyWithGuardian();
    const live = await watch(guardian, child);
    const res = await api.call('DELETE', '/account', tokenFor(guardian));
    assert.equal(res.status, 204);
    assert.equal(await live.receives(room(child)), false);
  });

  api.test('deleting a parent account ends subscriptions to its children', async () => {
    const { parent, child, guardian } = await familyWithGuardian();
    const live = await watch(guardian, child);
    const res = await api.call('DELETE', '/account', tokenFor(parent));
    assert.equal(res.status, 204);
    assert.equal(await live.receives(room(child)), false);
  });

  api.test('linking a new child device ends the old device subscription', async () => {
    const { parent, child } = await api.makeFamily();
    const live = await watch(child, child);
    const invite = await api.call('POST', '/child-invites', tokenFor(parent), {
      relinkChildId: child.id,
    });
    assert.equal(invite.status, 201);
    const joined = await api.call('POST', '/child-invites/join', 'none', {
      code: invite.body.code,
      name: 'Child',
    });
    assert.equal(joined.status, 201);
    assert.equal(await live.receives(room(child)), false);
  });

  api.test('an access level change keeps the subscription', async () => {
    const { parent, child, guardian } = await familyWithGuardian();
    const live = await watch(guardian, child);
    const res = await api.call('PATCH', '/guardians/access-level', tokenFor(parent), {
      childId: child.id,
      guardianId: guardian.id,
      accessLevel: 'co_parent',
    });
    assert.equal(res.status, 200);
    assert.equal(await live.receives(room(child)), true);
  });

  api.test('a subscribe that overlaps a revoke is refused', async () => {
    const { parent, child, guardian } = await familyWithGuardian();
    const live = await connect(tokenFor(guardian));
    const { pool } = await import('../db/pool.js');

    // Hold the first access answer until the revoke has finished.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const atCheck = new Promise<void>((resolve) => (reached = resolve));
    const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    let first = true;
    mock.method(pool, 'query', async (...args: unknown[]) => {
      const result = await query(...args);
      if (first && String(args[0]).includes('FROM child_approved_guardians')) {
        first = false;
        reached();
        await held;
      }
      return result;
    });

    const answer = live.ask(room(child));
    await atCheck;
    const res = await api.call('POST', '/guardians/revoke', tokenFor(parent), {
      childId: child.id,
      guardianId: guardian.id,
    });
    assert.equal(res.status, 200);
    release();
    assert.equal((await answer).event, 'error');
    assert.equal(await live.receives(room(child)), false);
  });
});

describe('live connection lifetime', () => {
  api.test('closes when the token expires', async () => {
    const { parent } = await api.makeFamily();
    const live = await connect(firebase.phoneToken(parent.uid, parent.phone, 2));
    const code = await Promise.race([
      live.closed,
      new Promise((resolve) => setTimeout(() => resolve('still open'), 4000)),
    ]);
    assert.equal(code, 4401);
  });
});
