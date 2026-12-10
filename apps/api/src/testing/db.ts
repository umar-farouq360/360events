import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import type { Database } from '../db/client';
import * as schema from '../db/schema';

function isPgTable(value: unknown): value is PgTable {
  return is(value, PgTable);
}

const allTableNames = Object.values(schema as Record<string, unknown>)
  .filter(isPgTable)
  .map((table) => getTableName(table));

/** TRUNCATE is not blocked by the append-only triggers, so it can reset every table between tests. */
export async function truncateAll(db: Database): Promise<void> {
  const list = allTableNames.map((name) => `"${name}"`).join(', ');
  await db.execute(sql.raw(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`));
}
