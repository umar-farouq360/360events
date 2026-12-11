import { and, count, desc, eq, inArray } from 'drizzle-orm';
import {
  assertTransition,
  REFUND_TRANSITIONS,
  type RefundRecord,
  type RefundStatus,
} from '@360events/shared';
import { events, orders, paymentAttempts, refunds, tickets } from '../../db/schema';
import { AfterCommit } from '../../lib/after-commit';
import { recordAudit, type DbExecutor, type RequestContext } from '../../lib/audit';
import { AppError, conflict, notFound } from '../../lib/errors';
import { postJournal } from '../../lib/ledger';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import type { OrderRow } from '../orders/fulfillment';
import { PaystackError } from '../../providers/paystack';
import { createRefundTx, type RefundRow } from './refund-core';

export function refundToDto(row: RefundRow): RefundRecord {
  return {
    id: row.id,
    orderId: row.orderId,
    eventId: row.eventId,
    userId: row.userId,
    reason: row.reason,
    ticketAmountKobo: row.ticketAmountKobo,
    feeAmountKobo: row.feeAmountKobo,
    totalRefundKobo: row.totalRefundKobo,
    status: row.status,
    ...(row.providerRef === null ? {} : { providerRef: row.providerRef }),
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    ...(row.submittedAt === null ? {} : { submittedAt: row.submittedAt.toISOString() }),
    ...(row.completedAt === null ? {} : { completedAt: row.completedAt.toISOString() }),
  };
}

const SYSTEM_CTX: RequestContext = { ip: 'system', userAgent: null };
/** Paystack refund statuses that mean the money has gone back. */
const PROVIDER_DONE = new Set(['processed', 'success', 'successful']);

export class RefundsService {
  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  /* ───────────── provider interaction (process-refund job) ───────────── */

  /**
   * Idempotent job body. Only an `approved` (or retryable `failed`) refund is submitted; anything already in
   * flight or finished is left alone, so a retried or duplicated job can never refund twice.
   * A timeout leaves the refund `processing` on purpose: we cannot know whether Paystack accepted it, and
   * blindly retrying could pay the customer twice. The sla-monitor surfaces it for a human.
   */
  async processRefund(refundId: string): Promise<'submitted' | 'skipped' | 'failed' | 'outcome_unknown'> {
    const claimed = await this.db.transaction(async (tx) => {
      const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).limit(1).for('update');
      if (refund === undefined || (refund.status !== 'approved' && refund.status !== 'failed')) return null;
      assertTransition('refund', REFUND_TRANSITIONS, refund.status, 'processing');
      const [updated] = await tx.update(refunds).set({ status: 'processing', submittedAt: new Date(this.deps.now()) }).where(eq(refunds.id, refundId)).returning();
      return updated ?? null;
    });
    if (claimed === null) return 'skipped';

    const [attempt] = claimed.paymentAttemptId === null ? [] : await this.db.select().from(paymentAttempts).where(eq(paymentAttempts.id, claimed.paymentAttemptId)).limit(1);
    if (attempt === undefined) {
      await this.markFailed(refundId, 'No successful payment is linked to this refund.');
      return 'failed';
    }

    try {
      const result = await this.deps.providers.payments.createRefund({
        transactionReference: attempt.reference,
        amountKobo: claimed.totalRefundKobo,
        merchantNote: `Refund ${claimed.id} (${claimed.reason})`,
      });
      await this.db.update(refunds).set({ providerRef: result.providerRefundId === '' ? null : result.providerRefundId }).where(eq(refunds.id, refundId));
      if (PROVIDER_DONE.has(result.status.toLowerCase())) await this.markSucceeded(refundId);
      return 'submitted';
    } catch (error: unknown) {
      if (error instanceof PaystackError && error.outcomeUnknown) {
        this.deps.logger.warn({ refundId }, 'refund submission outcome unknown; left processing for reconciliation');
        return 'outcome_unknown';
      }
      await this.markFailed(refundId, error instanceof Error ? error.message : 'unknown error');
      throw error; // lets pg-boss retry with backoff: failed -> processing is a legal, safe transition
    }
  }

  async markSucceeded(refundId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).limit(1).for('update');
      if (refund === undefined || refund.status === 'succeeded') return;
      assertTransition('refund', REFUND_TRANSITIONS, refund.status, 'succeeded');
      await tx.update(refunds).set({ status: 'succeeded', completedAt: new Date(this.deps.now()) }).where(eq(refunds.id, refundId));
      // The customer has been paid back: clear the liability against the cash we hold.
      await postJournal(tx, {
        description: `Refund ${refund.id} paid to customer`,
        eventId: refund.eventId,
        orderId: refund.orderId,
        refundId: refund.id,
        lines: [
          { account: 'refund_liability', debitKobo: refund.totalRefundKobo },
          { account: 'platform_clearing_asset', creditKobo: refund.totalRefundKobo },
        ],
      });
    });
  }

  async markFailed(refundId: string, reason: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).limit(1).for('update');
      if (refund === undefined || refund.status === 'failed' || refund.status === 'succeeded') return;
      assertTransition('refund', REFUND_TRANSITIONS, refund.status, 'failed');
      await tx.update(refunds).set({ status: 'failed', note: `${refund.note}${refund.note === '' ? '' : ' | '}Provider: ${reason}`.slice(0, 1000) }).where(eq(refunds.id, refundId));
      await recordAudit(tx, { actorId: null, actorLabel: 'system:refunds', action: 'refund.failed', entityType: 'refund', entityId: refundId, justification: reason }, SYSTEM_CTX);
    });
  }

  /** Paystack `refund.processed` / `refund.failed`: match by provider id, falling back to the original transaction. */
  async onProviderEvent(kind: 'processed' | 'failed', data: Record<string, unknown>): Promise<void> {
    const providerId = data['id'] === undefined ? undefined : String(data['id']);
    const transactionRef = typeof data['transaction_reference'] === 'string' ? data['transaction_reference'] : undefined;
    let refund: RefundRow | undefined;
    if (providerId !== undefined) [refund] = await this.db.select().from(refunds).where(eq(refunds.providerRef, providerId)).limit(1);
    if (refund === undefined && transactionRef !== undefined) {
      [refund] = await this.db
        .select({ refund: refunds })
        .from(refunds)
        .innerJoin(paymentAttempts, eq(paymentAttempts.id, refunds.paymentAttemptId))
        .where(and(eq(paymentAttempts.reference, transactionRef), eq(refunds.status, 'processing')))
        .limit(1)
        .then((rows) => rows.map((r) => r.refund));
    }
    if (refund === undefined) {
      this.deps.logger.warn({ providerId, transactionRef }, 'refund webhook for an unknown refund');
      return;
    }
    if (providerId !== undefined && refund.providerRef === null) await this.db.update(refunds).set({ providerRef: providerId }).where(eq(refunds.id, refund.id));
    if (kind === 'processed') await this.markSucceeded(refund.id);
    else await this.markFailed(refund.id, typeof data['status'] === 'string' ? `provider reported ${data['status']}` : 'provider reported failure');
  }

  /** Safety net for a lost after-commit enqueue: approved refunds nobody picked up are queued again. */
  async requeueStuckApproved(olderThanMs: number): Promise<number> {
    const cutoff = new Date(this.deps.now() - olderThanMs);
    const stuck = await this.db.select({ id: refunds.id, createdAt: refunds.createdAt }).from(refunds).where(eq(refunds.status, 'approved'));
    let queued = 0;
    for (const refund of stuck.filter((r) => r.createdAt < cutoff)) {
      await this.deps.queue.enqueue('process-refund', { refundId: refund.id }, { singletonKey: `refund:${refund.id}` });
      queued += 1;
    }
    return queued;
  }

  /* ───────────── creating refunds from user/admin actions ───────────── */

  /** DEC-005: after a reschedule, a ticket holder may claim back the ticket price (platform fee stays) until the deadline. */
  async claimRescheduleRefund(user: AuthUser, orderId: string): Promise<RefundRecord> {
    const after = new AfterCommit();
    const refund = await this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, user.id))).limit(1).for('update');
      if (order === undefined) throw notFound('Order not found.');
      const [event] = await tx.select().from(events).where(eq(events.id, order.eventId)).limit(1);
      if (event === undefined) throw notFound('Event not found.');
      if (event.rescheduledAt === null || event.rescheduleRefundDeadline === null) {
        throw conflict('NOT_RESCHEDULED', 'This event has not been rescheduled.');
      }
      if (this.deps.now() > event.rescheduleRefundDeadline.getTime()) {
        throw conflict('REFUND_WINDOW_CLOSED', 'The window to claim a refund for this reschedule has closed.');
      }
      if (order.status !== 'confirmed' && order.status !== 'completed') throw conflict('INVALID_STATE', 'Only paid orders can be refunded.');
      if (order.refundStatus !== 'none') throw conflict('ALREADY_REFUNDED', 'This order has already been refunded.');
      if (order.subtotalKobo === 0) throw conflict('NOTHING_TO_REFUND', 'This order was free, so there is nothing to refund.');
      return createRefundTx(
        this.deps,
        tx,
        { order, kind: 'post_sale', reason: 'rescheduled', ticketAmountKobo: order.subtotalKobo, feeAmountKobo: 0, note: 'Customer opted out after the event was rescheduled (ticket price refunded, platform fee retained).' },
        after,
      );
    });
    await after.run(this.deps.logger);
    return refundToDto(refund);
  }

  /** Exceptional refund decided by an admin (support dispute). The permission + step-up are checked by the route. */
  async discretionaryRefund(admin: AuthUser, input: { orderId: string; reason: RefundRow['reason']; note: string }, ctx: RequestContext): Promise<RefundRecord> {
    const after = new AfterCommit();
    const refund = await this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).limit(1).for('update');
      if (order === undefined) throw notFound('Order not found.');
      if (order.status !== 'confirmed' && order.status !== 'completed') throw conflict('INVALID_STATE', 'Only paid orders can be refunded.');
      // One exceptional refund per order. DEC-004: ticket price back, platform fee retained, unless the platform
      // itself was at fault (technical_fault), which refunds everything the customer paid.
      if (order.refundStatus !== 'none') throw conflict('ALREADY_REFUNDED', 'This order has already been refunded.');
      if (order.totalKobo === 0) throw conflict('NOTHING_TO_REFUND', 'This order was free, so there is nothing to refund.');
      const ticketAmountKobo = order.subtotalKobo;
      const feeAmountKobo = input.reason === 'technical_fault' ? order.feeKobo : 0;
      const created = await createRefundTx(
        this.deps,
        tx,
        { order, kind: 'post_sale', reason: input.reason, ticketAmountKobo, feeAmountKobo, note: input.note },
        after,
      );
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'finance:refund:process', action: 'refund.discretionary', entityType: 'refund', entityId: created.id, newState: { orderId: order.id, totalRefundKobo: created.totalRefundKobo }, justification: input.note },
        ctx,
      );
      return created;
    });
    await after.run(this.deps.logger);
    return refundToDto(refund);
  }

  /* ───────────── reads ───────────── */

  async adminList(filter: { status?: RefundStatus | undefined; page: number; pageSize: number }): Promise<Page<RefundRecord>> {
    const where = filter.status === undefined ? undefined : eq(refunds.status, filter.status);
    const [rows, totals] = await Promise.all([
      this.db.select().from(refunds).where(where).orderBy(desc(refunds.createdAt)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(refunds).where(where),
    ]);
    return pageOf(rows.map(refundToDto), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  async listMine(userId: string): Promise<RefundRecord[]> {
    const rows = await this.db.select().from(refunds).where(eq(refunds.userId, userId)).orderBy(desc(refunds.createdAt));
    return rows.map(refundToDto);
  }

  /** Orders of a cancelled event that still need their refund created (crash recovery / partial runs). */
  async cancelledEventOrdersAwaitingRefund(eventId: string, executor: DbExecutor = this.db): Promise<OrderRow[]> {
    return executor
      .select()
      .from(orders)
      .where(and(eq(orders.eventId, eventId), inArray(orders.status, ['confirmed', 'completed']), eq(orders.refundStatus, 'none')));
  }

  async liveTicketCount(orderId: string): Promise<number> {
    const [row] = await this.db.select({ n: count() }).from(tickets).where(and(eq(tickets.orderId, orderId), eq(tickets.status, 'issued')));
    return row?.n ?? 0;
  }
}

export { AppError };
