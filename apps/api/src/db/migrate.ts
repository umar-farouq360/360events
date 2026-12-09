import { pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, type Database } from './client';
import { getDatabaseUrl, getMigrationsFolder } from './env';

/** Applies every pending migration in apps/api/drizzle. Safe to run repeatedly. */
export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: getMigrationsFolder() });
}

async function main(): Promise<void> {
  const { db, pool } = createDb(getDatabaseUrl());
  try {
    await runMigrations(db);
    console.log('[db:migrate] migrations applied.');
  } finally {
    await pool.end();
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error('[db:migrate] failed:', error);
    process.exit(1);
  });
}
