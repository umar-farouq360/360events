import pg from 'pg';
import { createDb } from '../client';
import { getTestDatabaseUrl } from '../env';
import { runMigrations } from '../migrate';

/**
 * Creates the test database if it is missing, then migrates it. docker-compose only creates
 * it on the first boot of a fresh volume, so a pre-existing volume would otherwise break tests.
 */
async function ensureDatabaseExists(url: string): Promise<void> {
  const target = new URL(url);
  const dbName = target.pathname.replace(/^\//, '');
  if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`Unsafe test database name: ${dbName}`);

  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await client.connect();
  } catch (error: unknown) {
    throw new Error(
      `Cannot reach PostgreSQL at ${target.host}. Start it with "pnpm db:up" (or set TEST_DATABASE_URL). Cause: ${String(error)}`,
    );
  }
  try {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (found.rowCount === 0) await client.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await client.end();
  }
}

export async function setup(): Promise<void> {
  const url = getTestDatabaseUrl();
  await ensureDatabaseExists(url);
  const { db, pool } = createDb(url);
  try {
    await runMigrations(db);
  } finally {
    await pool.end();
  }
}
