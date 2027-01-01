import assert from 'node:assert/strict';
import { connect, type Socket } from 'node:net';
import { describe } from 'node:test';
import { apiHarness } from '../testSupport/apiHarness.js';
import { liveClients } from '../testSupport/liveClient.js';

process.env.FIREBASE_PROJECT_ID = '';

const api = apiHarness();
const live = liveClients(api.wsUrl);

/** Completes the handshake by hand, then sends bytes that are not a frame. */
async function sendGarbage(token: string): Promise<void> {
  const url = new URL(api.wsUrl(token));
  const socket: Socket = connect(Number(url.port), url.hostname);
  const closed = new Promise((resolve) => socket.once('close', resolve));
  socket.on('error', () => {});
  socket.write(
    [
      `GET ${url.pathname}${url.search} HTTP/1.1`,
      `Host: ${url.host}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}`,
      '\r\n',
    ].join('\r\n'),
  );
  await new Promise((resolve) => socket.once('data', resolve));
  socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  await closed;
}

describe('live socket', () => {
  api.test('a malformed frame ends only its own connection', async () => {
    const user = await api.makeUser(['parent']);
    const other = await live.connect(`dev:${user.uid}`);

    await sendGarbage(`dev:${user.uid}`);
    await sendGarbage('not-a-token');

    assert.equal((await other.ask(`parent:${user.id}`)).event, 'subscribed');
    live.closeAll();
  });
});
