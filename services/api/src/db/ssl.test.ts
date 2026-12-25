import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { databaseSslOptions } from './ssl.js';

describe('databaseSslOptions', () => {
  it('verifies the server certificate for hosted databases', () => {
    assert.deepEqual(
      databaseSslOptions('postgres://u:p@ep-x.aws.neon.tech/db', 'development'),
      { rejectUnauthorized: true },
    );
  });

  it('verifies the server certificate in production regardless of host', () => {
    assert.deepEqual(databaseSslOptions('postgres://u:p@db.internal/db', 'production'), {
      rejectUnauthorized: true,
    });
  });

  it('leaves TLS off for a local development database', () => {
    assert.equal(databaseSslOptions('postgres://u:p@localhost:5432/db', 'development'), undefined);
  });
});
