/**
 * Versioned platform policies. Both tables are APPEND-ONLY (enforced by a trigger in the
 * `append_only_and_ledger_balance` migration): to change a policy, insert a new row with a
 * later `effective_from`. Orders snapshot the fee row they were priced with, so history is
 * never rewritten (business rules §11 / §15.3).
 *
 * These live in their own file (not finance.ts) because `orders` references `fee_configs`
 * while finance tables reference `orders`; splitting avoids a circular module import.
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, uuid } from 'drizzle-orm/pg-core';
import { kobo, pk, timestamptz } from './columns';
import { users } from './identity';

export const feeConfigs = pgTable(
  'fee_configs',
  {
    id: pk(),
    percentageBasisPoints: integer('percentage_basis_points').notNull(),
    fixedKobo: kobo('fixed_kobo').notNull().default(0),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => users.id),
    effectiveFrom: timestamptz('effective_from').notNull().defaultNow(),
  },
  (t) => [
    index('fee_configs_effective_from_idx').on(t.effectiveFrom),
    check('fee_configs_bps_chk', sql`${t.percentageBasisPoints} BETWEEN 0 AND 10000`),
    check('fee_configs_fixed_chk', sql`${t.fixedKobo} >= 0`),
  ],
);

export const settlementConfigs = pgTable(
  'settlement_configs',
  {
    id: pk(),
    daysBeforeEvent: integer('days_before_event').notNull(),
    preEventCapPercent: integer('pre_event_cap_percent').notNull(),
    postEventReserveHours: integer('post_event_reserve_hours').notNull(),
    minimumPayoutKobo: kobo('minimum_payout_kobo').notNull().default(0),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => users.id),
    effectiveFrom: timestamptz('effective_from').notNull().defaultNow(),
  },
  (t) => [
    index('settlement_configs_effective_from_idx').on(t.effectiveFrom),
    check('settlement_configs_days_chk', sql`${t.daysBeforeEvent} >= 0`),
    check('settlement_configs_cap_chk', sql`${t.preEventCapPercent} BETWEEN 0 AND 100`),
    check('settlement_configs_reserve_chk', sql`${t.postEventReserveHours} >= 0`),
    check('settlement_configs_min_payout_chk', sql`${t.minimumPayoutKobo} >= 0`),
  ],
);
