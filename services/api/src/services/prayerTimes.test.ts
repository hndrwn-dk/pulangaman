import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { getRedis } from '../redis/client.js';
import { getMaghribTime } from './prayerTimes.js';

const LAT = -6.208763;
const LNG = 106.845599;

describe('getMaghribTime', () => {
  let requested: URL[];
  let logged: string;
  let reply: () => Response;

  beforeEach(() => {
    requested = [];
    logged = '';
    const redis = getRedis();
    mock.method(redis, 'get', async () => null);
    mock.method(redis, 'set', async () => 'OK');
    mock.method(globalThis, 'fetch', async (url: string) => {
      requested.push(new URL(url));
      return reply();
    });
    mock.method(console, 'warn', (...args: unknown[]) => {
      logged += JSON.stringify(args);
    });
  });
  afterEach(() => mock.restoreAll());

  it('asks for the time with a rounded position', async () => {
    reply = () => Response.json({ data: { timings: { Maghrib: '18:07 (WIB)' } } });

    const time = await getMaghribTime(LAT, LNG, '2027-01-02');

    assert.deepEqual(time, { hour: 18, minute: 7, source: 'api' });
    assert.equal(requested.length, 1);
    assert.equal(requested[0]?.searchParams.get('latitude'), '-6.21');
    assert.equal(requested[0]?.searchParams.get('longitude'), '106.85');
  });

  it('logs only the rounded position when no time is available', async () => {
    reply = () => new Response(null, { status: 503 });

    const time = await getMaghribTime(LAT, LNG, '2027-01-02');

    assert.equal(time.source, 'fallback');
    assert.match(logged, /-6\.21/);
    assert.doesNotMatch(logged, /6\.2087|106\.8455/);
  });
});
