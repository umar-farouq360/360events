import { and, asc, eq, sql } from 'drizzle-orm';
import { formatNaira, type RefundReason } from '@360events/shared';
import { events, orders, paymentAttempts, refunds, ticketTiers, tickets, users } from '../../db/schema';
import type { AfterCommit } from '../../lib/after-commit';
import type { DbExecutor } from '../../lib/audit';
import { AppError, conflict } from '../../lib/errors';
import { postJournal } from '../../lib/ledger';
import type { ServiceDeps } from '../deps';
import { lockTiers, type OrderRow } from '../orders/fulfillment';

export type RefundRow = typeof refunds.$inferSelect;

/**
 * post_sale   - a confirmed sale is (partly) given back: tickets are revoked, the organizer's share is reduced.
 * unfulfilled - money arrived for an order we cannot fulfil (late payment, cancelled order): refund it all.
 * duplicate   - a second payment for an order that is already paid: refund it, the order itself is unchanged.
 */
export type RefundKind = 'post_sale' | 'unfulfilled' | 'duplicate';

export interface CreateRefundInput {
  order: OrderRow;
  kind: RefundKind;
  reason: RefundReason;
  ticketAmountKobo: number;
  feeAmountKobo: number;
  note: string;
  /** The payment being refunded. Defaults to the order's earliest successful payment (the one that confirmed it). */
  paymentAttemptId?: string;
}

/**
 * Creates an APPROVED refund inside the caller's transaction (the caller holds the order row lock) and
 * performs every state change that must be atomic with it (invariant 4 and 15):
 *   tickets revoked + inventory released + order refund counters + ledger journal.
 * The provider call itself happens later in the process-refund job, never inside this transaction.
 */
export async function createRefundTx(deps: ServiceDeps, tx: DbExecutor, input: CreateRefundInput, after: AfterCommit): Promise<RefundRow> {
  const { order } = input;
  const total = input.ticketAmountKobo + input.feeAmountKobo;
  if (total <= 0) throw new AppError('INVALID_REFUND', 'A refund must be for more than zero.', 400);

  if (input.kind === 'post_sale') {
    const remaining = order.totalKobo - order.refundedAmountKobo;
    if (total > remaining) {
      throw conflict('REFUND_EXCEEDS_ORDER', 'That refund is more than what is left to refund on this order.', { remainingKobo: remaining });
    }
    const orderTickets = await tx.select().from(tickets).where(eq(tickets.orderId, order.id)).for('update');
    if (orderTickets.some((t) => t.status === 'checked_in')) {
      throw conflict('TICKETS_ALREADY_USED', 'Some tickets on this order were already used at the event.');
    }
    const live = orderTickets.filter((t) => t.status === 'issued');
    if (live.length > 0) {
      await tx.update(tickets).set({ status: 'revoked', revokedReason: `refund:${input.reason}` }).where(and(eq(tickets.orderId, order.id), eq(tickets.status, 'issued')));
      // Seats go back on sale.
      const perTier = new Map<string, number>();
      for (const t of live) perTier.set(t.tierId, (perTier.get(t.tierId) ?? 0) + 1);
      await lockTiers(tx, [...perTier.keys()]);
      for (const [tierId, count] of perTier) {
        await tx.update(ticketTiers).set({ soldCount: sql`greatest(${ticketTiers.soldCount} - ${count}, 0)` }).where(eq(ticketTiers.id, tierId));
      }
    }
    const newRefunded = order.refundedAmountKobo + total;
    await tx.update(orders).set({ refundedAmountKobo: newRefunded, refundStatus: newRefunded === order.totalKobo ? 'full' : 'partial' }).where(eq(orders.id, order.id));
  } else if (input.kind === 'unfulfilled') {
    await tx.update(orders).set({ refundedAmountKobo: total, refundStatus: 'full' }).where(eq(orders.id, order.id));
  }

  let paymentAttemptId = input.paymentAttemptId ?? null;
  if (paymentAttemptId === null) {
    const [confirming] = await tx
      .select({ id: paymentAttempts.id })
      .from(paymentAttempts)
      .where(and(eq(paymentAttempts.orderId, order.id), eq(paymentAttempts.status, 'successful')))
      .orderBy(asc(paymentAttempts.verifiedAt))
      .limit(1);
    paymentAttemptId = confirming?.id ?? null;
  }

  const [refund] = await tx
    .insert(refunds)
    .values({
      paymentAttemptId,
      orderId: order.id,
      eventId: order.eventId,
      userId: order.userId,
      reason: input.reason,
      ticketAmountKobo: input.ticketAmountKobo,
      feeAmountKobo: input.feeAmountKobo,
      totalRefundKobo: total,
      status: 'approved',
      note: input.note,
    })
    .returning();
  if (refund === undefined) throw new Error('refund insert failed');

  if (input.kind === 'post_sale') {
    await postJournal(tx, {
      description: `Refund approved for order ${order.id} (${input.reason})`,
      eventId: order.eventId,
      orderId: order.id,
      refundId: refund.id,
      lines: [
        ...(input.ticketAmountKobo > 0 ? [{ account: 'organizer_payable_liability' as const, debitKobo: input.ticketAmountKobo }] : []),
        ...(input.feeAmountKobo > 0 ? [{ account: 'platform_fee_revenue' as const, debitKobo: input.feeAmountKobo }] : []),
        { account: 'refund_liability', creditKobo: total },
      ],
    });
  } else {
    // The customer's money was received but never became revenue or an organizer balance: park it as a refund liability.
    await postJournal(tx, {
      description: `Unfulfilled/duplicate payment on order ${order.id}`,
      eventId: order.eventId,
      orderId: order.id,
      refundId: refund.id,
      lines: [
        { account: 'platform_clearing_asset', debitKobo: total },
        { account: 'refund_liability', creditKobo: total },
      ],
    });
  }

  const [buyer] = await tx.select().from(users).where(eq(users.id, order.userId)).limit(1);
  const [event] = await tx.select({ title: events.title }).from(events).where(eq(events.id, order.eventId)).limit(1);
  after.add(() => deps.queue.enqueue('process-refund', { refundId: refund.id }, { singletonKey: `refund:${refund.id}` }));
  if (buyer !== undefined) {
    after.add(() =>
      deps.notifier.notify(
        buyer.email,
        {
          subject: `Your refund for ${event?.title ?? 'your order'} is on its way`,
          paragraphs: [
            `We have started a refund of ${formatNaira(total)}${event === undefined ? '' : ` for ${event.title}`}.`,
            'It normally reaches your original payment method within 5 to 10 working days, depending on your bank.',
          ],
        },
        `refund-started:${refund.id}`,
      ),
    );
  }
  return refund;
}
