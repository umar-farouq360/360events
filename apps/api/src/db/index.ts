import { createDb } from './client';
import { getDatabaseUrl } from './env';

export { createDb, type Database, type DbHandle } from './client';
export * as schema from './schema';

// pg.Pool connects lazily, so importing this module does not open a connection by itself.
const handle = createDb(getDatabaseUrl());

export const pool = handle.pool;
export const db = handle.db;

/** Drains the pool. Call on shutdown (server, worker, scripts) so the process can exit. */
export async function closeDb(): Promise<void> {
  await pool.end();
}
