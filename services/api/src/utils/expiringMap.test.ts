import assert from 'node:assert/strict';
import { it } from 'node:test';
import { dropExpired } from './expiringMap.js';

it('drops only the entries that have expired', () => {
  const entries = new Map([
    ['old', { until: 10 }],
    ['current', { until: 30 }],
  ]);
  dropExpired(entries, (entry) => entry.until <= 20);
  assert.deepEqual([...entries.keys()], ['current']);
});
