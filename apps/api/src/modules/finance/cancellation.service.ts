import { and, eq, inArray } from 'drizzle-orm';
import { assertTransition, EVENT_TRANSITIONS } from '@360events/shared';
import { eventChangeRequests, events, orders, payouts, tickets, users } from '../../db/schema';
import { AfterCommit } from '../../lib/after-commit';
import { recordAudit, type RequestContext } from '../../lib/audit';
import { conflict, notFound } from '../../lib/errors';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import type { OrdersService } from '../orders/orders.service';
import { createRefundTx } from './refund-core';
import type { RefundsService } from './refunds.service';

export interface CancellationResult {
  eventId: string;
  pendingOrdersCancelled: number;
  refundsCreated: number;
  freeOrdersRevoked: number;
}

/**
 * Cancels an event and gives every paying customer their ticket price back (DEC-021: only an admin can do this
 * once tickets exist). Done in two phases so a huge event never holds one giant transaction:
 *   1. one transaction flips the event to cancelled (this instantly stops sales and scanning) and releases pending orders;
 *   2. each paid order is refunded in its own small transaction. Phase 2 is idempotent and re-run by the sweep job.
 */
export class CancellationService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly orders: OrdersService,
    private readonly refunds: RefundsService,
  ) {}

  private get db() {
    return this.deps.db;
  }

  async cancelEvent(admin: AuthUser, eventId: string, reason: string, ctx: RequestContext, requestId?: string): Promise<CancellationResult> {
    const after = new AfterCommit();
    let pendingCancelled = 0;
    await this.db.transaction(async (tx) => {
      const [event] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1).for('update');
      if (event === undefined) throw notFound('Event not found.');
      try {
        assertTransition('event', EVENT_TRANSITIONS, event.status, 'cancelled');
      } catch {
        throw conflict('INVALID_STATE', `An event that is ${event.status.replaceAll('_', ' ')} cannot be cancelled.`);
      }
      const now = new Date(this.deps.now());
      await tx.update(events).set({ status: 'cancelled', reviewNote: reason, updatedAt: now }).where(eq(events.id, eventId));

      const pending = await tx.select().from(orders).where(and(eq(orders.eventId, eventId), eq(orders.status, 'pending'))).for('update');
      for (const order of pending) {
        await this.orders.releaseReservation(tx, order, 'cancelled');
        pendingCancelled += 1;
      }

      // Unpaid payout allocations are frozen (§7.5). Money already in flight is left to settle.
      await tx.update(payouts).set({ status: 'cancelled' }).where(and(eq(payouts.eventId, eventId), inArray(payouts.status, ['pending', 'eligible', 'on_hold'])));

      // Settle the organizer's open requests: the one that triggered this is approved, the rest are moot.
      await tx.update(eventChangeRequests).set({ status: 'approved', reviewedBy: admin.id, reviewedAt: now }).where(and(eq(eventChangeRequests.eventId, eventId), eq(eventChangeRequests.status, 'pending'), requestId === undefined ? eq(eventChangeRequests.type, 'cancellation') : eq(eventChangeRequests.id, requestId)));
      await tx.update(eventChangeRequests).set({ status: 'rejected', reviewedBy: admin.id, reviewedAt: now }).where(and(eq(eventChangeRequests.eventId, eventId), eq(eventChangeRequests.status, 'pending')));

      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'events:approve', action: 'event.cancelled', entityType: 'event', entityId: eventId, previousState: { status: event.status }, newState: { status: 'cancelled', pendingOrdersCancelled: pendingCancelled }, justification: reason },
        ctx,
      );
      const [organizer] = await tx.select({ email: users.email }).from(users).where(eq(users.id, event.organizerId)).limit(1);
      if (organizer !== undefined) {
        after.add(() =>
          this.deps.notifier.notify(organizer.email, { subject: `"${event.title}" was cancelled`, paragraphs: [`An administrator cancelled "${event.title}".`, `Reason: ${reason}`, 'All ticket holders are being refunded their ticket price automatically.'] }, `event-cancelled:${eventId}`),
        );
      }
    });
    await after.run(this.deps.logger);

    const result = await this.refundPaidOrders(eventId);
    return { eventId, pendingOrdersCancelled: pendingCancelled, ...result };
  }

  /** Phase 2. Safe to call repeatedly: an order is only refunded while its refund status is still `none`. */
  async refundPaidOrders(eventId: string): Promise<{ refundsCreated: number; freeOrdersRevoked: number }> {
    let refundsCreated = 0;
    let freeOrdersRevoked = 0;
    const [event] = await this.db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (event === undefined || event.status !== 'cancelled') return { refundsCreated, freeOrdersRevoked };

    const awaiting = await this.refunds.cancelledEventOrdersAwaitingRefund(eventId);
    for (const candidate of awaiting) {
      const after = new AfterCommit();
      try {
        const created = await this.db.transaction(async (tx) => {
          const [order] = await tx.select().from(orders).where(eq(orders.id, candidate.id)).limit(1).for('update');
          if (order === undefined || order.refundStatus !== 'none' || (order.status !== 'confirmed' && order.status !== 'completed')) return 'skip' as const;
          if (order.subtotalKobo === 0) {
            await tx.update(tickets).set({ status: 'revoked', revokedReason: 'event_cancelled' }).where(and(eq(tickets.orderId, order.id), eq(tickets.status, 'issued')));
            return 'free' as const;
          }
          await createRefundTx(
            this.deps,
            tx,
            { order, kind: 'post_sale', reason: 'organizer_cancellation', ticketAmountKobo: order.subtotalKobo, feeAmountKobo: 0, note: `Event "${event.title}" was cancelled; ticket price refunded, platform fee retained.` },
            after,
          );
          return 'refund' as const;
        });
        await after.run(this.deps.logger);
        if (created === 'refund') refundsCreated += 1;
        if (created === 'free') freeOrdersRevoked += 1;
      } catch (error: unknown) {
        // One bad order (e.g. tickets already scanned) must not strand everyone else; the sweep alerts on leftovers.
        this.deps.logger.error({ err: error, orderId: candidate.id, eventId }, 'cancellation: could not refund order');
      }
    }
    return { refundsCreated, freeOrdersRevoked };
  }

  /** Sweep helper: cancelled events that still have unrefunded paid orders. */
  async eventsWithOutstandingRefunds(): Promise<string[]> {
    const cancelled = await this.db.select({ id: events.id }).from(events).where(eq(events.status, 'cancelled'));
    const outstanding: string[] = [];
    for (const { id } of cancelled) {
      if ((await this.refunds.cancelledEventOrdersAwaitingRefund(id)).length > 0) outstanding.push(id);
    }
    return outstanding;
  }
}
