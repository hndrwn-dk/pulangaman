import pg from 'pg';
import { config } from '../config.js';
import { databaseSslOptions } from './ssl.js';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  ssl: databaseSslOptions(config.DATABASE_URL, config.NODE_ENV),
  // Fail a request instead of queueing it without limit when the pool is busy.
  connectionTimeoutMillis: 10_000,
});

export async function checkDatabase(): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    return true;
  } finally {
    client.release();
  }
}
