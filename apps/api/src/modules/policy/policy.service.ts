import { desc, lte } from 'drizzle-orm';
import { feeConfigs, settlementConfigs } from '../../db/schema';
import type { DbExecutor } from '../../lib/audit';
import { AppError } from '../../lib/errors';

export type FeeConfigRow = typeof feeConfigs.$inferSelect;
export type SettlementConfigRow = typeof settlementConfigs.$inferSelect;

/** The fee policy in force at `at`: the newest row whose effective_from has passed. */
export async function currentFeeConfig(executor: DbExecutor, at: Date): Promise<FeeConfigRow> {
  const [row] = await executor
    .select()
    .from(feeConfigs)
    .where(lte(feeConfigs.effectiveFrom, at))
    .orderBy(desc(feeConfigs.effectiveFrom), desc(feeConfigs.id))
    .limit(1);
  if (row === undefined) throw new AppError('CONFIG_MISSING', 'Platform fee configuration is missing.', 500);
  return row;
}

export async function currentSettlementConfig(executor: DbExecutor, at: Date): Promise<SettlementConfigRow> {
  const [row] = await executor
    .select()
    .from(settlementConfigs)
    .where(lte(settlementConfigs.effectiveFrom, at))
    .orderBy(desc(settlementConfigs.effectiveFrom), desc(settlementConfigs.id))
    .limit(1);
  if (row === undefined) throw new AppError('CONFIG_MISSING', 'Settlement configuration is missing.', 500);
  return row;
}
