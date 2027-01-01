import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { apiHarness } from '../testSupport/apiHarness.js';

process.env.FIREBASE_PROJECT_ID = '';

const api = apiHarness();

describe('location upload order', () => {
  api.test('an older position is stored without replacing the latest one', async () => {
    const { child } = await api.makeFamily();
    await api.query(`UPDATE child_profiles SET last_seen_at = now() WHERE user_id = $1`, [
      child.id,
    ]);
    const lastSeen = async () =>
      (
        await api.query<{ last_seen_at: Date }>(
          `SELECT last_seen_at FROM child_profiles WHERE user_id = $1`,
          [child.id],
        )
      ).rows[0].last_seen_at.getTime();
    const before = await lastSeen();
    const recordedAt = new Date(Date.now() - 3_600_000).toISOString();

    const res = await api.call('POST', '/location', `dev:${child.uid}`, {
      lat: 1,
      lng: 1,
      recordedAt,
    });

    assert.equal(res.status, 202);
    assert.equal(await lastSeen(), before);
    const stored = await api.query<{ recorded_at: Date }>(
      `SELECT recorded_at FROM location_history WHERE child_id = $1`,
      [child.id],
    );
    assert.deepEqual(
      stored.rows.map((r) => r.recorded_at.toISOString()),
      [recordedAt],
    );
  });

  api.test('a last-seen time in the future does not hold back new positions', async () => {
    const { child } = await api.makeFamily();
    await api.query(
      `UPDATE child_profiles SET last_seen_at = now() + interval '2 days' WHERE user_id = $1`,
      [child.id],
    );

    const res = await api.call('POST', '/location', `dev:${child.uid}`, { lat: 1, lng: 1 });

    assert.equal(res.status, 202);
    const profile = await api.query<{ current: boolean }>(
      `SELECT last_seen_at <= now() + interval '1 minute' AS current
       FROM child_profiles WHERE user_id = $1`,
      [child.id],
    );
    assert.equal(profile.rows[0].current, true);
  });
});
