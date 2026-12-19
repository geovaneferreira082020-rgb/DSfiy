import pg from 'pg';
import { env } from './env.js';

function connectionString() {
  const url = new URL(env.DATABASE_URL);
  url.searchParams.delete('sslmode');
  url.searchParams.delete('ssl');
  return url.toString();
}

function sslOptions() {
  if (env.DATABASE_SSL === 'disable') return false;
  return env.DATABASE_CA
    ? { rejectUnauthorized: true, ca: env.DATABASE_CA }
    : { rejectUnauthorized: true };
}

export const pool = new pg.Pool({
  connectionString: connectionString(),
  ssl: sslOptions(),
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
  idle_in_transaction_session_timeout: 10000,
  application_name: 'dsfiy-api'
});

pool.on('error', (err) => {
  console.error('[pg] erro em conexão ociosa:', err.message);
});
