import { sql } from 'drizzle-orm';
import type { DbExecutor } from './audit';

/** Serialises concurrent transactions that touch the same logical key; released at commit/rollback. */
export async function advisoryLock(executor: DbExecutor, key: string): Promise<void> {
  await executor.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}
