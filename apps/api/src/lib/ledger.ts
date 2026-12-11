import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { assertKobo, type LedgerAccount } from '@360events/shared';
import { ledgerEntries } from '../db/schema';
import type { DbExecutor } from './audit';

/**
 * Chart of accounts (all amounts in kobo):
 *  platform_clearing_asset      (debit-normal)  money we hold at the provider
 *  platform_fee_revenue         (credit-normal) platform fees earned
 *  organizer_payable_liability  (credit-normal) ticket money owed to organizers
 *  refund_liability             (credit-normal) money owed back to customers
 *  payout_clearing              (credit-normal) money committed to an in-flight organizer transfer
 *  organizer_reserve_liability  reserved for a future explicit reserve ledger; the reserve is currently derived
 */
export interface JournalLine {
  account: LedgerAccount;
  debitKobo?: number;
  creditKobo?: number;
}

export interface JournalInput {
  description: string;
  eventId?: string;
  orderId?: string;
  refundId?: string;
  payoutId?: string;
  lines: JournalLine[];
}

/**
 * Posts one balanced journal inside the caller's transaction. Balance is asserted here AND by the
 * deferred database trigger, so neither a coding mistake nor a direct SQL insert can unbalance the books.
 */
export async function postJournal(executor: DbExecutor, input: JournalInput): Promise<string> {
  if (input.lines.length < 2) throw new Error('A journal needs at least two lines');
  let debits = 0;
  let credits = 0;
  for (const line of input.lines) {
    const debit = line.debitKobo ?? 0;
    const credit = line.creditKobo ?? 0;
    assertKobo(debit, 'debitKobo');
    assertKobo(credit, 'creditKobo');
    if (debit > 0 === credit > 0) throw new Error(`Journal line for ${line.account} must have exactly one positive side`);
    debits += debit;
    credits += credit;
  }
  if (debits !== credits) throw new Error(`Unbalanced journal "${input.description}": debits ${debits} !== credits ${credits}`);

  const journalGroupId = randomUUID();
  await executor.insert(ledgerEntries).values(
    input.lines.map((line) => ({
      journalGroupId,
      eventId: input.eventId ?? null,
      orderId: input.orderId ?? null,
      refundId: input.refundId ?? null,
      payoutId: input.payoutId ?? null,
      account: line.account,
      debitKobo: line.debitKobo ?? 0,
      creditKobo: line.creditKobo ?? 0,
      description: input.description,
    })),
  );
  return journalGroupId;
}

/** Net credit-normal balance (credits − debits) of one account for one event. May be negative. */
export async function eventLiabilityBalance(executor: DbExecutor, eventId: string, account: LedgerAccount): Promise<number> {
  const [row] = await executor
    .select({ balance: sql<string>`coalesce(sum(${ledgerEntries.creditKobo} - ${ledgerEntries.debitKobo}), 0)` })
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.eventId, eventId), eq(ledgerEntries.account, account)));
  return Number(row?.balance ?? 0);
}
