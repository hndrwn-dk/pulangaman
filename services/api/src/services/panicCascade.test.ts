import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { apiHarness } from '../testSupport/apiHarness.js';

// Nothing listens on port 1, so every SMS fails.
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: '',
  SMS_PROVIDER: 'http',
  SMS_HTTP_URL: 'http://127.0.0.1:1/',
  PANIC_SMS_DELAY_MS: '50',
  PANIC_ESCALATE_DELAY_MS: '100',
});

const api = apiHarness();

describe('panic cascade', () => {
  api.test('still alerts guardians when SMS cannot be sent', async () => {
    const family = await api.makeFamily();
    const guardian = await api.makeUser(['guardian']);
    await api.linkGuardian(guardian, family);
    await api.query(
      `INSERT INTO guardian_profiles (user_id, status) VALUES ($1, 'active')
       ON CONFLICT (user_id) DO UPDATE SET status = 'active'`,
      [guardian.id],
    );
    await api.query(
      `INSERT INTO emergency_contacts (child_id, name, phone, priority)
       VALUES ($1, 'Nenek', '+99900000001', 1)`,
      [family.child.id],
    );

    const reply = await api.call('POST', '/panic/trigger', `dev:${family.child.uid}`, {});
    assert.equal(reply.status, 201);

    let alerted = 0;
    for (let i = 0; i < 50 && !alerted; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const rows = await api.query(
        `SELECT 1 FROM panic_alert_recipients WHERE alert_id = $1 AND user_id = $2`,
        [reply.body.alertId, guardian.id],
      );
      alerted = rows.rowCount ?? 0;
    }
    assert.equal(alerted, 1);
  });
});
