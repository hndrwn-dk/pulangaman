import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it } from 'node:test';
import express from 'express';
import { TRUSTED_PROXIES } from './trustedProxies.js';

const CLOUDFLARE = '172.68.1.1';
const INTERNAL = '10.1.2.3';

async function clientIp(forwardedFor?: string): Promise<string> {
  const app = express().set('trust proxy', TRUSTED_PROXIES);
  app.get('/', (req, res) => void res.send(req.ip));
  const server = createServer(app).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
      headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
    });
    return await res.text();
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

it('reads the caller address through the hosting proxies', async () => {
  assert.equal(await clientIp(`203.0.113.7, ${CLOUDFLARE}, ${INTERNAL}`), '203.0.113.7');
  assert.equal(await clientIp(`203.0.113.7, ${CLOUDFLARE}`), '203.0.113.7');
  assert.equal(await clientIp('2001:db8::7, 2a06:98c0::1'), '2001:db8::7');
});

it('ignores addresses the caller put in the header', async () => {
  assert.equal(
    await clientIp(`198.51.100.1, 203.0.113.7, ${CLOUDFLARE}, ${INTERNAL}`),
    '203.0.113.7',
  );
});

it('uses the socket address without a proxy', async () => {
  assert.equal(await clientIp(), '127.0.0.1');
});
