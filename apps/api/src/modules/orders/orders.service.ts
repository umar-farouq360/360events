import { and, count, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import {
  assertTransition,
  calculateFeeKobo,
  DEFAULT_PER_CUSTOMER_EVENT_LIMIT,
  ORDER_TRANSITIONS,
  PAYMENT_GRACE_MS,
  RESERVATION_DURATION_MS,
  type CreateOrderInput,
  type Order,
  type OrderLineItem,
  type OrderQuoteInput,
} from '@360events/shared';
import { events, orderItems, orders, ticketTiers, users } from '../../db/schema';
import type { DbExecutor } from '../../lib/audit';
import { AfterCommit } from '../../lib/after-commit';
import { conflict, notFound } from '../../lib/errors';
import { advisoryLock } from '../../lib/locks';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import { isUniqueViolation } from '../../lib/pg-errors';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import { currentFeeConfig } from '../policy/policy.service';
import { abandonOpenAttempts, fulfilOrder, lockTiers, type OrderRow } from './fulfillment';
import { orderToDto } from './order.mapper';

export interface OrderQuote {
  eventId: string;
  items: OrderLineItem[];
  subtotalKobo: number;
  feeKobo: number;
  totalKobo: number;
  feePercentageBps: number;
  currency: 'NGN';
}

interface Prepared {
  quote: OrderQuote;
  feeSnapshotId: string;
  event: typeof events.$inferSelect;
  lines: { tierId: string; tierName: string; quantity: number; unitPriceKobo: number; lineSubtotalKobo: number }[];
}

export class OrdersService {
  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  /**
   * Validates everything a purchase depends on and prices it. With `lock` the tier rows are locked
   * (FOR UPDATE, fixed order) so the availability check and the later reservation cannot interleave
   * with another buyer: this is what makes overselling impossible.
   */
  private async prepare(tx: DbExecutor, input: OrderQuoteInput, lock: boolean): Promise<Prepared> {
    const now = new Date(this.deps.now());
    const [event] = await tx.select().from(events).where(eq(events.id, input.eventId)).limit(1);
    // An unpublished event is not purchasable and not even discoverable (invariant 1).
    if (event === undefined || !['published', 'suspended', 'cancelled', 'completed'].includes(event.status)) throw notFound('Event not found.');
    if (event.status !== 'published') throw conflict('EVENT_NOT_ON_SALE', `Tickets are not on sale: this event is ${event.status}.`);
    if (event.endAt <= now) throw conflict('EVENT_ENDED', 'This event has already ended.');
    const [organizer] = await tx.select({ status: users.organizerStatus }).from(users).where(eq(users.id, event.organizerId)).limit(1);
    if (organizer?.status !== 'active') throw conflict('EVENT_NOT_ON_SALE', 'Tickets for this event are temporarily unavailable.');

    const tierIds = input.items.map((i) => i.tierId);
    const tiers = lock
      ? await lockTiers(tx, tierIds)
      : await tx.select().from(ticketTiers).where(inArray(ticketTiers.id, tierIds));

    const lines: Prepared['lines'] = [];
    for (const item of input.items) {
      const tier = tiers.find((t) => t.id === item.tierId);
      if (tier === undefined || tier.eventId !== event.id) throw notFound('That ticket type does not belong to this event.');
      if (!tier.isActive || tier.salesStartAt > now || tier.salesEndAt < now) {
        throw conflict('TIER_NOT_ON_SALE', `"${tier.name}" is not on sale right now.`);
      }
      if (item.quantity > tier.maxPerOrder) {
        throw conflict('EXCEEDS_TIER_LIMIT', `You can buy at most ${tier.maxPerOrder} "${tier.name}" tickets per order.`, { tierId: tier.id, max: tier.maxPerOrder });
      }
      const available = tier.capacity - tier.soldCount - tier.reservedCount;
      if (item.quantity > available) {
        throw conflict('SOLD_OUT', available <= 0 ? `"${tier.name}" is sold out.` : `Only ${available} "${tier.name}" ticket${available === 1 ? '' : 's'} left.`, { tierId: tier.id, available });
      }
      lines.push({ tierId: tier.id, tierName: tier.name, quantity: item.quantity, unitPriceKobo: tier.priceKobo, lineSubtotalKobo: tier.priceKobo * item.quantity });
    }

    const feeConfig = await currentFeeConfig(tx, now);
    const subtotalKobo = lines.reduce((sum, line) => sum + line.lineSubtotalKobo, 0);
    const feeKobo = calculateFeeKobo(subtotalKobo, { percentageBasisPoints: feeConfig.percentageBasisPoints, fixedKobo: feeConfig.fixedKobo });
    return {
      event,
      feeSnapshotId: feeConfig.id,
      lines,
      quote: {
        eventId: event.id,
        items: lines.map(({ tierId, tierName, quantity, unitPriceKobo, lineSubtotalKobo }) => ({ tierId, tierName, quantity, unitPriceKobo, lineSubtotalKobo })),
        subtotalKobo,
        feeKobo,
        totalKobo: subtotalKobo + feeKobo,
        feePercentageBps: feeConfig.percentageBasisPoints,
        currency: 'NGN',
      },
    };
  }

  quote(input: OrderQuoteInput): Promise<OrderQuote> {
    return this.prepare(this.db, input, false).then((p) => p.quote);
  }

  private async toDto(row: OrderRow, executor: DbExecutor = this.db): Promise<Order> {
    const [items, [event]] = await Promise.all([
      executor.select().from(orderItems).where(eq(orderItems.orderId, row.id)),
      executor.select({ title: events.title }).from(events).where(eq(events.id, row.eventId)).limit(1),
    ]);
    return orderToDto(row, items, event?.title ?? '');
  }

  /** The same idempotency key must mean the same purchase; anything else is a client bug we refuse to guess about. */
  private async sameRequest(tx: DbExecutor, existing: OrderRow, input: CreateOrderInput): Promise<boolean> {
    if (existing.eventId !== input.eventId) return false;
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));
    if (items.length !== input.items.length) return false;
    return input.items.every((wanted) => items.some((i) => i.tierId === wanted.tierId && i.quantity === wanted.quantity));
  }

  async create(user: AuthUser, input: CreateOrderInput): Promise<{ order: Order; created: boolean }> {
    const after = new AfterCommit();
    try {
      const result = await this.db.transaction(async (tx) => {
        await advisoryLock(tx, `order:${user.id}:${input.eventId}`);

        const [existing] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.userId, user.id), eq(orders.idempotencyKey, input.idempotencyKey)))
          .limit(1);
        if (existing !== undefined) {
          if (!(await this.sameRequest(tx, existing, input))) {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'That idempotency key was already used for a different order.');
          }
          return { row: existing, created: false };
        }

        const prepared = await this.prepare(tx, input, true);
        if (prepared.quote.totalKobo !== input.expectedTotalKobo) {
          throw conflict('PRICE_CHANGED', 'The price changed since you last viewed it.', {
            subtotalKobo: prepared.quote.subtotalKobo,
            feeKobo: prepared.quote.feeKobo,
            totalKobo: prepared.quote.totalKobo,
          });
        }

        // Per-customer cap across this customer's still-active orders (refunded seats are freed).
        const [held] = await tx
          .select({ quantity: sql<string>`coalesce(sum(${orderItems.quantity}), 0)` })
          .from(orderItems)
          .innerJoin(orders, eq(orders.id, orderItems.orderId))
          .where(and(eq(orders.userId, user.id), eq(orders.eventId, input.eventId), inArray(orders.status, ['pending', 'confirmed', 'completed']), sql`${orders.refundStatus} <> 'full'`));
        const requested = input.items.reduce((sum, i) => sum + i.quantity, 0);
        if (Number(held?.quantity ?? 0) + requested > DEFAULT_PER_CUSTOMER_EVENT_LIMIT) {
          throw conflict('CUSTOMER_LIMIT_EXCEEDED', `You can hold at most ${DEFAULT_PER_CUSTOMER_EVENT_LIMIT} tickets for one event.`, { limit: DEFAULT_PER_CUSTOMER_EVENT_LIMIT });
        }

        const now = new Date(this.deps.now());
        const [order] = await tx
          .insert(orders)
          .values({
            userId: user.id,
            eventId: input.eventId,
            subtotalKobo: prepared.quote.subtotalKobo,
            feeKobo: prepared.quote.feeKobo,
            totalKobo: prepared.quote.totalKobo,
            feeSnapshotId: prepared.feeSnapshotId,
            feePercentageBps: prepared.quote.feePercentageBps,
            reservationExpiresAt: new Date(now.getTime() + RESERVATION_DURATION_MS),
            idempotencyKey: input.idempotencyKey,
          })
          .returning();
        if (order === undefined) throw new Error('order insert failed');
        await tx.insert(orderItems).values(prepared.lines.map((line) => ({ orderId: order.id, ...line })));
        for (const line of prepared.lines) {
          await tx.update(ticketTiers).set({ reservedCount: sql`${ticketTiers.reservedCount} + ${line.quantity}` }).where(eq(ticketTiers.id, line.tierId));
        }

        // Free orders skip payment entirely: confirm in the same transaction.
        if (order.totalKobo === 0) {
          await fulfilOrder(this.deps, tx, order, { reclaim: false }, after);
          const [confirmed] = await tx.select().from(orders).where(eq(orders.id, order.id)).limit(1);
          return { row: confirmed ?? order, created: true };
        }
        return { row: order, created: true };
      });
      await after.run(this.deps.logger);
      return { order: await this.toDto(result.row), created: result.created };
    } catch (error: unknown) {
      // Two simultaneous submissions with the same key: the loser re-reads the winner's order.
      if (isUniqueViolation(error)) {
        const [existing] = await this.db
          .select()
          .from(orders)
          .where(and(eq(orders.userId, user.id), eq(orders.idempotencyKey, input.idempotencyKey)))
          .limit(1);
        if (existing !== undefined) return { order: await this.toDto(existing), created: false };
      }
      throw error;
    }
  }

  async listMine(userId: string, page: number, pageSize: number): Promise<Page<Order>> {
    const where = eq(orders.userId, userId);
    const [rows, totals] = await Promise.all([
      this.db.select().from(orders).where(where).orderBy(desc(orders.createdAt)).limit(pageSize).offset(offsetOf(page, pageSize)),
      this.db.select({ total: count() }).from(orders).where(where),
    ]);
    return pageOf(await Promise.all(rows.map((row) => this.toDto(row))), totals[0]?.total ?? 0, page, pageSize);
  }

  async getMine(userId: string, orderId: string): Promise<Order> {
    const [row] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).limit(1);
    if (row === undefined) throw notFound('Order not found.');
    return this.toDto(row);
  }

  /** Gives the seats back and stops the order waiting for money. */
  async releaseReservation(tx: DbExecutor, order: OrderRow, to: 'expired' | 'cancelled'): Promise<void> {
    assertTransition('order', ORDER_TRANSITIONS, order.status, to);
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    await lockTiers(tx, items.map((i) => i.tierId));
    for (const item of items) {
      await tx
        .update(ticketTiers)
        .set({ reservedCount: sql`greatest(${ticketTiers.reservedCount} - ${item.quantity}, 0)` })
        .where(eq(ticketTiers.id, item.tierId));
    }
    await tx.update(orders).set({ status: to }).where(eq(orders.id, order.id));
    await abandonOpenAttempts(tx, order.id);
  }

  async cancelPending(userId: string, orderId: string): Promise<Order> {
    const row = await this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).limit(1).for('update');
      if (order === undefined) throw notFound('Order not found.');
      if (order.status !== 'pending') throw conflict('INVALID_STATE', `An order that is ${order.status} cannot be cancelled.`);
      await this.releaseReservation(tx, order, 'cancelled');
      const [updated] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
      return updated ?? order;
    });
    return this.toDto(row);
  }

  /**
   * Job entry point (every minute): releases reservations whose time AND payment grace have run out.
   * Each order is handled in its own transaction and re-checked under lock, so it is safe to run
   * concurrently with a payment confirmation and safe to run twice.
   */
  async expireDueReservations(limit = 200): Promise<number> {
    const nowDate = new Date(this.deps.now());
    const due = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.status, 'pending'), lt(sql`greatest(${orders.reservationExpiresAt}, coalesce(${orders.paymentGraceUntil}, ${orders.reservationExpiresAt}))`, nowDate)))
      .limit(limit);
    let expired = 0;
    for (const { id } of due) {
      const done = await this.db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, id)).limit(1).for('update');
        const stillDue =
          order !== undefined &&
          order.status === 'pending' &&
          Math.max(order.reservationExpiresAt.getTime(), order.paymentGraceUntil?.getTime() ?? 0) < nowDate.getTime();
        if (!stillDue) return false;
        await this.releaseReservation(tx, order, 'expired');
        return true;
      });
      if (done) expired += 1;
    }
    return expired;
  }
}

export { PAYMENT_GRACE_MS };
