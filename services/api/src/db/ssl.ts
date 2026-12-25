const HOSTED_DATABASE = /sslmode=require|neon\.tech|render\.com|\.aws\./i;

/**
 * TLS options for the Postgres driver. Hosted databases always verify the
 * server certificate; local development connects without TLS.
 */
export function databaseSslOptions(
  databaseUrl: string,
  nodeEnv: string | undefined,
): { rejectUnauthorized: true } | undefined {
  return nodeEnv === 'production' || HOSTED_DATABASE.test(databaseUrl)
    ? { rejectUnauthorized: true }
    : undefined;
}
