import { and, count, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import {
  assertTransition,
  formatNaira,
  meetsPayoutThreshold,
  PAYOUT_TRANSITIONS,
  type PayoutRecord,
  type PayoutStatus,
} from '@360events/shared';
import { balanceHolds, events, ledgerEntries, organizerApplications, payouts, users } from '../../db/schema';
import { AfterCommit } from '../../lib/after-commit';
import { recordAudit, type DbExecutor, type RequestContext } from '../../lib/audit';
import { conflict, notFound } from '../../lib/errors';
import { eventLiabilityBalance, postJournal } from '../../lib/ledger';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import { currentSettlementConfig } from '../policy/policy.service';
import { PaystackError } from '../../providers/paystack';

type PayoutRow = typeof payouts.$inferSelect;
const SYSTEM_CTX: RequestContext = { ip: 'system', userAgent: null };
const OPEN_PRE_EVENT: PayoutStatus[] = ['pending', 'eligible', 'processing', 'on_hold', 'failed'];

import type { EventFinancials } from '@360events/shared';
export type { EventFinancials };

const num = (value: string | null | undefined): number => Number(value ?? 0);

/** Every figure comes from the ledger, the one source of truth (§15), never from re-adding orders. */
export async function eventFinancials(executor: DbExecutor, eventId: string): Promise<EventFinancials> {
  const sumOf = (column: typeof ledgerEntries.creditKobo | typeof ledgerEntries.debitKobo) => sql<string>`coalesce(sum(${column}), 0)`;
  const payable = (condition: ReturnType<typeof and>, column: typeof ledgerEntries.creditKobo | typeof ledgerEntries.debitKobo) =>
    executor.select({ v: sumOf(column) }).from(ledgerEntries).where(and(eq(ledgerEntries.eventId, eventId), eq(ledgerEntries.account, 'organizer_payable_liability'), condition));

  const [[gross], [refunded], [fees]] = await Promise.all([
    payable(and(isNotNull(ledgerEntries.orderId), isNull(ledgerEntries.refundId), isNull(ledgerEntries.payoutId)), ledgerEntries.creditKobo),
    payable(isNotNull(ledgerEntries.refundId), ledgerEntries.debitKobo),
    executor.select({ v: sumOf(ledgerEntries.creditKobo) }).from(ledgerEntries).where(and(eq(ledgerEntries.eventId, eventId), eq(ledgerEntries.account, 'platform_fee_revenue'), isNull(ledgerEntries.refundId))),
  ]);
  const payableNow = await eventLiabilityBalance(executor, eventId, 'organizer_payable_liability');
  const [paidRows] = await executor.select({ v: sql<string>`coalesce(sum(${payouts.amountKobo}), 0)` }).from(payouts).where(and(eq(payouts.eventId, eventId), eq(payouts.status, 'paid')));
  const [flightRows] = await executor.select({ v: sql<string>`coalesce(sum(${payouts.amountKobo}), 0)` }).from(payouts).where(and(eq(payouts.eventId, eventId), eq(payouts.status, 'processing')));
  return {
    eventId,
    grossSalesKobo: num(gross?.v),
    platformFeesKobo: num(fees?.v),
    refundsDeductedKobo: num(refunded?.v),
    payableKobo: payableNow,
    paidOutKobo: num(paidRows?.v),
    inFlightKobo: num(flightRows?.v),
  };
}

export class PayoutsService {
  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  /* ───────────── DTOs & reads ───────────── */

  private async toDtos(rows: PayoutRow[]): Promise<PayoutRecord[]> {
    if (rows.length === 0) return [];
    const [evs, orgs] = await Promise.all([
      this.db.select({ id: events.id, title: events.title }).from(events).where(inArray(events.id, [...new Set(rows.map((r) => r.eventId))])),
      this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.organizerId))])),
    ]);
    return rows.map((row) => ({
      id: row.id,
      eventId: row.eventId,
      eventTitle: evs.find((e) => e.id === row.eventId)?.title ?? '',
      organizerId: row.organizerId,
      organizerName: orgs.find((o) => o.id === row.organizerId)?.name ?? '',
      milestoneType: row.milestoneType,
      grossSalesKobo: row.grossSalesKobo,
      platformFeesKobo: row.platformFeesKobo,
      refundsDeductedKobo: row.refundsDeductedKobo,
      reserveHeldKobo: row.reserveHeldKobo,
      amountKobo: row.amountKobo,
      bankSummary: row.bankSummary,
      status: row.status,
      ...(row.transferRef === null ? {} : { transferRef: row.transferRef }),
      ...(row.approvedBy === null ? {} : { approvedBy: row.approvedBy }),
      ...(row.approvedAt === null ? {} : { approvedAt: row.approvedAt.toISOString() }),
      ...(row.paidAt === null ? {} : { paidAt: row.paidAt.toISOString() }),
      ...(row.holdReason === null ? {} : { holdReason: row.holdReason }),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async adminList(filter: { status?: PayoutStatus | undefined; page: number; pageSize: number }): Promise<Page<PayoutRecord>> {
    const where = filter.status === undefined ? undefined : eq(payouts.status, filter.status);
    const [rows, totals] = await Promise.all([
      this.db.select().from(payouts).where(where).orderBy(desc(payouts.createdAt)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(payouts).where(where),
    ]);
    return pageOf(await this.toDtos(rows), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  async listMine(organizerId: string): Promise<PayoutRecord[]> {
    const rows = await this.db.select().from(payouts).where(eq(payouts.organizerId, organizerId)).orderBy(desc(payouts.createdAt));
    return this.toDtos(rows);
  }

  /** §16: gross sales, fees, refunds, amount payable and amount paid are shown separately. */
  async eventFinance(user: AuthUser, eventId: string): Promise<{ financials: EventFinancials; payouts: PayoutRecord[] }> {
    const [event] = await this.db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (event === undefined || event.organizerId !== user.id) throw notFound('Event not found.');
    const rows = await this.db.select().from(payouts).where(eq(payouts.eventId, eventId)).orderBy(desc(payouts.createdAt));
    return { financials: await eventFinancials(this.db, eventId), payouts: await this.toDtos(rows) };
  }

  /* ───────────── milestones (sla-monitor) ───────────── */

  private async bankDetails(organizerId: string) {
    const [application] = await this.db
      .select()
      .from(organizerApplications)
      .where(and(eq(organizerApplications.userId, organizerId), eq(organizerApplications.status, 'approved')))
      .orderBy(desc(organizerApplications.createdAt))
      .limit(1);
    return application;
  }

  /**
   * DEC-006/007: a capped share becomes payable shortly before the event, the reserve after it. The (event,
   * milestone) unique key means a repeated or concurrent run cannot create the same payout twice.
   */
  async evaluateMilestones(): Promise<{ created: number }> {
    const now = new Date(this.deps.now());
    const settlement = await currentSettlementConfig(this.db, now);
    let created = 0;

    const consider = async (event: typeof events.$inferSelect, milestone: 'pre_event' | 'post_event_reserve'): Promise<void> => {
      const bank = await this.bankDetails(event.organizerId);
      if (bank === undefined) {
        this.deps.logger.warn({ eventId: event.id }, 'payout skipped: organizer has no approved bank details');
        return;
      }
      const fin = await eventFinancials(this.db, event.id);
      const payable = fin.payableKobo;
      const amount = milestone === 'pre_event' ? Math.floor((payable * settlement.preEventCapPercent) / 100) : payable;
      if (!meetsPayoutThreshold(milestone, amount, settlement.minimumPayoutKobo)) return;
      if (await this.activeHold(this.db, event.organizerId, event.id)) {
        this.deps.logger.warn({ eventId: event.id }, 'payout skipped: balance is on hold');
        return;
      }

      const inserted = await this.db
        .insert(payouts)
        .values({
          eventId: event.id,
          organizerId: event.organizerId,
          milestoneType: milestone,
          grossSalesKobo: fin.grossSalesKobo,
          platformFeesKobo: fin.platformFeesKobo,
          refundsDeductedKobo: fin.refundsDeductedKobo,
          reserveHeldKobo: payable - amount,
          amountKobo: amount,
          bankSummary: `${bank.bankName} ****${bank.accountNumber.slice(-4)}`,
          status: 'eligible',
        })
        .onConflictDoNothing({ target: [payouts.eventId, payouts.milestoneType] })
        .returning({ id: payouts.id });
      if (inserted.length > 0) created += 1;
    };

    const preCutoff = new Date(now.getTime() + settlement.daysBeforeEvent * 86_400_000);
    const preCandidates = await this.db.select().from(events).where(and(eq(events.status, 'published'), lt(events.startAt, preCutoff), sql`${events.endAt} > ${now}`));
    for (const event of preCandidates) {
      const existing = await this.db.select({ id: payouts.id }).from(payouts).where(and(eq(payouts.eventId, event.id), eq(payouts.milestoneType, 'pre_event'))).limit(1);
      if (existing.length === 0) await consider(event, 'pre_event');
    }

    const postCutoff = new Date(now.getTime() - settlement.postEventReserveHours * 3_600_000);
    const postCandidates = await this.db.select().from(events).where(and(eq(events.status, 'completed'), lt(events.endAt, postCutoff)));
    for (const event of postCandidates) {
      const related = await this.db.select().from(payouts).where(eq(payouts.eventId, event.id));
      if (related.some((p) => p.milestoneType === 'post_event_reserve')) continue;
      // The pre-event payout must be settled first, or its money would still count as "remaining".
      if (related.some((p) => p.milestoneType === 'pre_event' && OPEN_PRE_EVENT.includes(p.status))) continue;
      await consider(event, 'post_event_reserve');
    }
    return { created };
  }

  /* ───────────── balance holds (DEC-009) ───────────── */

  /** True while an unreleased hold covers this organizer or this event. */
  private async activeHold(db: DbExecutor, organizerId: string, eventId: string): Promise<boolean> {
    const rows = await db
      .select({ id: balanceHolds.id })
      .from(balanceHolds)
      .where(and(isNull(balanceHolds.releasedAt), or(eq(balanceHolds.organizerId, organizerId), eq(balanceHolds.eventId, eventId))))
      .limit(1);
    return rows.length > 0;
  }

  async placeHold(admin: AuthUser, target: { organizerId?: string; eventId?: string }, reason: string, ctx: RequestContext) {
    return this.db.transaction(async (tx) => {
      if (target.eventId !== undefined) {
        const [event] = await tx.select({ id: events.id }).from(events).where(eq(events.id, target.eventId)).limit(1);
        if (event === undefined) throw notFound('Event not found.');
      } else if (target.organizerId !== undefined) {
        const [organizer] = await tx.select({ id: users.id }).from(users).where(eq(users.id, target.organizerId)).limit(1);
        if (organizer === undefined) throw notFound('Organizer not found.');
      }
      const [hold] = await tx
        .insert(balanceHolds)
        .values({ organizerId: target.organizerId ?? null, eventId: target.eventId ?? null, reason, placedBy: admin.id })
        .returning();
      if (hold === undefined) throw new Error('hold insert failed');
      await recordAudit(tx, { actorId: admin.id, actorLabel: 'admin', permission: 'finance:payout:approve', action: 'balance.held', entityType: 'balance_hold', entityId: hold.id, justification: reason }, ctx);
      // Anything already waiting for approval is frozen too; money already sent cannot be recalled.
      await tx
        .update(payouts)
        .set({ status: 'on_hold', holdReason: reason })
        .where(and(inArray(payouts.status, ['eligible', 'pending']), target.eventId !== undefined ? eq(payouts.eventId, target.eventId) : eq(payouts.organizerId, target.organizerId ?? '')));
      return hold;
    });
  }

  async releaseHold(admin: AuthUser, holdId: string, reason: string, ctx: RequestContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [hold] = await tx.select().from(balanceHolds).where(eq(balanceHolds.id, holdId)).limit(1).for('update');
      if (hold === undefined) throw notFound('Hold not found.');
      if (hold.releasedAt !== null) throw conflict('INVALID_STATE', 'This hold was already released.');
      await tx.update(balanceHolds).set({ releasedAt: new Date(this.deps.now()), releasedBy: admin.id, releaseReason: reason }).where(eq(balanceHolds.id, holdId));
      // Payouts frozen by this hold go back to waiting for approval; ones held individually for another reason stay held.
      const scope = hold.eventId !== null ? eq(payouts.eventId, hold.eventId) : eq(payouts.organizerId, hold.organizerId ?? '');
      await tx.update(payouts).set({ status: 'eligible', holdReason: null }).where(and(eq(payouts.status, 'on_hold'), eq(payouts.holdReason, hold.reason), scope));
      await recordAudit(tx, { actorId: admin.id, actorLabel: 'admin', permission: 'finance:payout:approve', action: 'balance.released', entityType: 'balance_hold', entityId: holdId, justification: reason }, ctx);
    });
  }

  async listHolds(): Promise<Array<typeof balanceHolds.$inferSelect>> {
    return this.db.select().from(balanceHolds).orderBy(desc(balanceHolds.placedAt)).limit(200);
  }

  /* ───────────── admin decisions ───────────── */

  async approve(admin: AuthUser, payoutId: string, ctx: RequestContext): Promise<PayoutRecord> {
    const after = new AfterCommit();
    const row = await this.db.transaction(async (tx) => {
      const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).limit(1).for('update');
      if (payout === undefined) throw notFound('Payout not found.');
      if (payout.status !== 'eligible' && payout.status !== 'failed') {
        throw conflict('INVALID_STATE', `A payout that is ${payout.status.replaceAll('_', ' ')} cannot be approved.`);
      }
      if (await this.activeHold(tx, payout.organizerId, payout.eventId)) {
        throw conflict('BALANCE_HELD', 'This balance is on hold. Release the hold before approving a payout.');
      }
      // Re-check against the ledger NOW: refunds since it became eligible may have reduced what is owed.
      const payable = await eventLiabilityBalance(tx, payout.eventId, 'organizer_payable_liability');
      const amount = Math.min(payout.amountKobo, payable);
      if (amount <= 0) throw conflict('NOTHING_PAYABLE', 'Refunds have reduced the balance for this event to zero, so there is nothing to pay out.');
      assertTransition('payout', PAYOUT_TRANSITIONS, payout.status, 'processing');

      const now = new Date(this.deps.now());
      const [updated] = await tx
        .update(payouts)
        .set({ status: 'processing', amountKobo: amount, approvedBy: admin.id, approvedAt: now, holdReason: null, transferRef: null })
        .where(eq(payouts.id, payoutId))
        .returning();
      if (updated === undefined) throw new Error('payout update failed');
      // Commit the money: it leaves what we owe the organizer and sits in "payout in flight".
      await postJournal(tx, {
        description: `Payout ${payoutId} approved (${payout.milestoneType})`,
        eventId: payout.eventId,
        payoutId,
        lines: [
          { account: 'organizer_payable_liability', debitKobo: amount },
          { account: 'payout_clearing', creditKobo: amount },
        ],
      });
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'finance:payout:approve', action: 'payout.approved', entityType: 'payout', entityId: payoutId, previousState: { status: payout.status, amountKobo: payout.amountKobo }, newState: { status: 'processing', amountKobo: amount } },
        ctx,
      );
      after.add(() => this.deps.queue.enqueue('disburse-payout', { payoutId }, { singletonKey: `payout:${payoutId}:${now.getTime()}` }));
      return updated;
    });
    await after.run(this.deps.logger);
    const [dto] = await this.toDtos([row]);
    if (dto === undefined) throw new Error('payout dto missing');
    return dto;
  }

  async hold(admin: AuthUser, payoutId: string, reason: string, ctx: RequestContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).limit(1).for('update');
      if (payout === undefined) throw notFound('Payout not found.');
      try {
        assertTransition('payout', PAYOUT_TRANSITIONS, payout.status, 'on_hold');
      } catch {
        throw conflict('INVALID_STATE', `A payout that is ${payout.status.replaceAll('_', ' ')} cannot be put on hold.`);
      }
      await tx.update(payouts).set({ status: 'on_hold', holdReason: reason }).where(eq(payouts.id, payoutId));
      await recordAudit(tx, { actorId: admin.id, actorLabel: 'admin', permission: 'finance:payout:approve', action: 'payout.held', entityType: 'payout', entityId: payoutId, previousState: { status: payout.status }, newState: { status: 'on_hold' }, justification: reason }, ctx);
    });
  }

  async release(admin: AuthUser, payoutId: string, reason: string, ctx: RequestContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).limit(1).for('update');
      if (payout === undefined) throw notFound('Payout not found.');
      if (payout.status !== 'on_hold') throw conflict('INVALID_STATE', 'Only a payout on hold can be released.');
      await tx.update(payouts).set({ status: 'eligible', holdReason: null }).where(eq(payouts.id, payoutId));
      await recordAudit(tx, { actorId: admin.id, actorLabel: 'admin', permission: 'finance:payout:approve', action: 'payout.released', entityType: 'payout', entityId: payoutId, previousState: { status: 'on_hold' }, newState: { status: 'eligible' }, justification: reason }, ctx);
    });
  }

  /* ───────────── disbursement (disburse-payout job) ───────────── */

  /**
   * Sends the transfer. The reference derived from the payout id and approval time is the idempotency key: Paystack refuses a second transfer
   * with the same reference, so a retried job cannot pay twice. A failure never loops automatically; it is
   * reversed in the ledger and an admin decides whether to retry.
   */
  async disburse(payoutId: string): Promise<'paid' | 'pending' | 'failed' | 'skipped' | 'outcome_unknown'> {
    const [payout] = await this.db.select().from(payouts).where(eq(payouts.id, payoutId)).limit(1);
    if (payout === undefined || payout.status !== 'processing' || payout.transferRef !== null) return 'skipped';
    // Unique per approval, so an admin retry after a failure is a fresh transfer, while a duplicated job for the SAME
    // approval reuses the reference and Paystack refuses to pay it twice. (Paystack limit: 50 chars, lowercase.)
    const reference = `po-${payout.id.replaceAll('-', '')}-${(payout.approvedAt?.getTime() ?? 0).toString(36)}`;
    const payments = this.deps.providers.payments;
    if (await this.activeHold(this.db, payout.organizerId, payout.eventId)) {
      return this.stopHeldTransfer(payoutId, reference);
    }
    const bank = await this.bankDetails(payout.organizerId);
    if (bank === undefined) {
      await this.markFailed(payoutId, 'Organizer has no approved bank details.');
      return 'failed';
    }

    try {
      const { recipientCode } = await payments.createTransferRecipient({ name: bank.resolvedAccountName, accountNumber: bank.accountNumber, bankCode: bank.bankCode });
      const result = await payments.initiateTransfer({ amountKobo: payout.amountKobo, recipientCode, reference, reason: `360Events payout ${payout.milestoneType}` });
      await this.db.update(payouts).set({ transferRef: reference }).where(eq(payouts.id, payoutId));
      return this.applyTransferStatus(payoutId, result.status);
    } catch (error: unknown) {
      if (error instanceof PaystackError && error.outcomeUnknown) {
        await this.db.update(payouts).set({ transferRef: reference }).where(eq(payouts.id, payoutId));
        return 'outcome_unknown';
      }
      // A definite refusal. If the transfer in fact exists (a retry of a half-finished attempt) adopt its real state.
      try {
        const existing = await payments.verifyTransfer(reference);
        await this.db.update(payouts).set({ transferRef: reference }).where(eq(payouts.id, payoutId));
        return this.applyTransferStatus(payoutId, existing.status);
      } catch {
        await this.markFailed(payoutId, error instanceof Error ? error.message : 'transfer rejected');
        return 'failed';
      }
    }
  }

  /**
   * A hold placed after approval stops the transfer, and the failure path reverses the ledger posting.
   * A retried job may already have sent the money and crashed before saving the reference, so Paystack
   * is asked first: reversing a sent transfer would let an admin pay the same money twice.
   */
  private async stopHeldTransfer(payoutId: string, reference: string): Promise<'paid' | 'pending' | 'failed' | 'outcome_unknown'> {
    try {
      const sent = await this.deps.providers.payments.verifyTransfer(reference);
      await this.db.update(payouts).set({ transferRef: reference }).where(eq(payouts.id, payoutId));
      return this.applyTransferStatus(payoutId, sent.status);
    } catch (error: unknown) {
      const notFound = error instanceof PaystackError && (error.providerStatus === 404 || error.providerStatus === 400);
      // Without a definite answer the payout stays processing; reconciliation queues it again.
      if (!notFound) return 'outcome_unknown';
    }
    await this.markFailed(payoutId, 'Balance placed on hold after approval.');
    return 'failed';
  }

  private async applyTransferStatus(payoutId: string, status: string): Promise<'paid' | 'pending' | 'failed'> {
    const s = status.toLowerCase();
    if (s === 'success') {
      await this.markPaid(payoutId);
      return 'paid';
    }
    if (s === 'failed' || s === 'reversed' || s === 'rejected') {
      await this.markFailed(payoutId, `transfer ${s}`);
      return 'failed';
    }
    return 'pending';
  }

  async markPaid(payoutId: string): Promise<void> {
    const after = new AfterCommit();
    await this.db.transaction(async (tx) => {
      const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).limit(1).for('update');
      if (payout === undefined || payout.status === 'paid') return;
      assertTransition('payout', PAYOUT_TRANSITIONS, payout.status, 'paid');
      await tx.update(payouts).set({ status: 'paid', paidAt: new Date(this.deps.now()) }).where(eq(payouts.id, payoutId));
      await postJournal(tx, {
        description: `Payout ${payoutId} transferred to organizer`,
        eventId: payout.eventId,
        payoutId,
        lines: [
          { account: 'payout_clearing', debitKobo: payout.amountKobo },
          { account: 'platform_clearing_asset', creditKobo: payout.amountKobo },
        ],
      });
      await recordAudit(tx, { actorId: null, actorLabel: 'system:payouts', action: 'payout.paid', entityType: 'payout', entityId: payoutId, newState: { amountKobo: payout.amountKobo } }, SYSTEM_CTX);
      const [organizer] = await tx.select({ email: users.email }).from(users).where(eq(users.id, payout.organizerId)).limit(1);
      if (organizer !== undefined) {
        after.add(() =>
          this.deps.notifier.notify(organizer.email, { subject: 'Your payout is on its way', paragraphs: [`We sent ${formatNaira(payout.amountKobo)} to ${payout.bankSummary}.`] }, `payout-paid:${payoutId}`),
        );
      }
    });
    await after.run(this.deps.logger);
  }

  async markFailed(payoutId: string, reason: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [payout] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).limit(1).for('update');
      if (payout === undefined || payout.status !== 'processing') return;
      assertTransition('payout', PAYOUT_TRANSITIONS, payout.status, 'failed');
      await tx.update(payouts).set({ status: 'failed', holdReason: reason.slice(0, 500) }).where(eq(payouts.id, payoutId));
      // The money never left: put it back on what we owe the organizer.
      await postJournal(tx, {
        description: `Payout ${payoutId} failed; reversed`,
        eventId: payout.eventId,
        payoutId,
        lines: [
          { account: 'payout_clearing', debitKobo: payout.amountKobo },
          { account: 'organizer_payable_liability', creditKobo: payout.amountKobo },
        ],
      });
      await recordAudit(tx, { actorId: null, actorLabel: 'system:payouts', action: 'payout.failed', entityType: 'payout', entityId: payoutId, justification: reason }, SYSTEM_CTX);
    });
  }

  async onTransferEvent(kind: 'success' | 'failed', data: Record<string, unknown>): Promise<void> {
    const reference = data['reference'];
    if (typeof reference !== 'string') return;
    const [payout] = await this.db.select().from(payouts).where(eq(payouts.transferRef, reference)).limit(1);
    if (payout === undefined) {
      this.deps.logger.warn({ reference }, 'transfer webhook for an unknown payout');
      return;
    }
    if (kind === 'success') await this.markPaid(payout.id);
    else await this.markFailed(payout.id, 'provider reported the transfer failed or was reversed');
  }

  /** Settles in-flight payouts whose webhook never arrived, and re-queues ones whose job never ran. */
  async reconcileProcessing(olderThanMs: number): Promise<number> {
    const cutoff = new Date(this.deps.now() - olderThanMs);
    const stuck = await this.db.select().from(payouts).where(and(eq(payouts.status, 'processing'), lt(payouts.approvedAt, cutoff)));
    let touched = 0;
    for (const payout of stuck) {
      if (payout.transferRef === null) {
        await this.deps.queue.enqueue('disburse-payout', { payoutId: payout.id }, { singletonKey: `payout:${payout.id}:retry:${Math.floor(this.deps.now() / 600_000)}` });
        touched += 1;
        continue;
      }
      try {
        const result = await this.deps.providers.payments.verifyTransfer(payout.transferRef);
        const outcome = await this.applyTransferStatus(payout.id, result.status);
        if (outcome !== 'pending') touched += 1;
      } catch (error: unknown) {
        this.deps.logger.error({ err: error, payoutId: payout.id }, 'reconcile: could not verify transfer');
      }
    }
    return touched;
  }
}
