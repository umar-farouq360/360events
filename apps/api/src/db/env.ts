import fs from 'node:fs';
import path from 'node:path';
import { config } from 'dotenv';
import { z } from 'zod';

/**
 * Walks up from the working directory to the folder holding pnpm-workspace.yaml.
 * (We avoid import.meta.dirname because drizzle-kit loads this file as CommonJS.)
 */
export function findRepoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`Could not find pnpm-workspace.yaml above ${start}. Run commands through pnpm.`);
    }
    dir = parent;
  }
}

/** Absolute path of the folder holding the generated SQL migrations. */
export function getMigrationsFolder(): string {
  return path.join(findRepoRoot(), 'apps', 'api', 'drizzle');
}

// The single .env lives at the repository root (docker-compose reads it too).
config({ path: path.join(findRepoRoot(), '.env'), quiet: true });

const LOCAL_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/threesixty_events';
const LOCAL_TEST_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/threesixty_events_test';

const urlSchema = z.string().url();

/** Production must set DATABASE_URL explicitly; locally we fall back to the docker-compose database. */
export function getDatabaseUrl(): string {
  const fromEnv = process.env['DATABASE_URL'];
  if (fromEnv !== undefined && fromEnv !== '') return urlSchema.parse(fromEnv);
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('DATABASE_URL must be set when NODE_ENV=production.');
  }
  return LOCAL_DATABASE_URL;
}

/**
 * The test database is truncated by the integration tests, so we refuse to use any
 * database whose name does not end in `_test`. This protects your dev data from a typo.
 */
export function getTestDatabaseUrl(): string {
  const fromEnv = process.env['TEST_DATABASE_URL'];
  const url = urlSchema.parse(fromEnv !== undefined && fromEnv !== '' ? fromEnv : LOCAL_TEST_DATABASE_URL);
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!/^[a-z0-9_]+_test$/.test(dbName)) {
    throw new Error(
      `Refusing to run tests against database "${dbName}": TEST_DATABASE_URL must point at a database whose name ends in "_test".`,
    );
  }
  return url;
}
