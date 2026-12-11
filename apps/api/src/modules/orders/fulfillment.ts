import { asc, eq, inArray, sql, type AnyColumn } from 'drizzle-orm';
import { assertTransition, ORDER_TRANSITIONS } from '@360events/shared';
import { events, orderItems, orders, paymentAttempts, ticketTiers, users } from '../../db/schema';
import type { AfterCommit } from '../../lib/after-commit';
import type { DbExecutor } from '../../lib/audit';
import { postJournal } from '../../lib/ledger';
import type { ServiceDeps } from '../deps';
import { formatEventTime } from '../events/events.mapper';
import { issueTickets } from '../tickets/tickets.service';

export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;

/** Locks the tiers of an order in a fixed (id) order, so two orders can never deadlock on each other. */
export async function lockTiers(executor: DbExecutor, tierIds: string[]) {
  return executor.select().from(ticketTiers).where(inArray(ticketTiers.id, tierIds)).orderBy(asc(ticketTiers.id)).for('update');
}

export type FulfilmentResult = 'confirmed' | 'sold_out';

/**
 * Turns a paid (or free) order into a confirmed sale: inventory moves reserved -> sold, tickets are
 * issued, the ledger records the money, and the confirmation email is queued for after commit.
 *
 * `reclaim` is the §8.3.1 path: the reservation had already expired and been released, so seats must
 * be re-taken and may no longer exist, in which case nothing is changed and 'sold_out' is returned.
 * The caller MUST hold the order row lock.
 */
export async function fulfilOrder(
  deps: ServiceDeps,
  tx: DbExecutor,
  order: OrderRow,
  options: { reclaim: boolean; attemptId?: string | undefined },
  after: AfterCommit,
): Promise<FulfilmentResult> {
  const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  const tiers = await lockTiers(tx, items.map((i) => i.tierId));

  if (options.reclaim) {
    for (const item of items) {
      const tier = tiers.find((t) => t.id === item.tierId);
      if (tier === undefined || tier.capacity - tier.soldCount - tier.reservedCount < item.quantity) return 'sold_out';
    }
  }
  for (const item of items) {
    await tx
      .update(ticketTiers)
      .set(
        options.reclaim
          ? { soldCount: sqlAdd(ticketTiers.soldCount, item.quantity) }
          : { soldCount: sqlAdd(ticketTiers.soldCount, item.quantity), reservedCount: sqlAdd(ticketTiers.reservedCount, -item.quantity) },
      )
      .where(eq(ticketTiers.id, item.tierId));
  }

  assertTransition('order', ORDER_TRANSITIONS, order.status, 'confirmed');
  const now = new Date(deps.now());
  const free = order.totalKobo === 0;
  await tx
    .update(orders)
    .set({ status: 'confirmed', paymentStatus: free ? 'not_required' : 'successful', confirmedAt: now, paymentGraceUntil: null })
    .where(eq(orders.id, order.id));

  const [buyer] = await tx.select().from(users).where(eq(users.id, order.userId)).limit(1);
  const [event] = await tx.select().from(events).where(eq(events.id, order.eventId)).limit(1);
  if (buyer === undefined || event === undefined) throw new Error('order without buyer or event');

  const issued = await issueTickets(tx, deps.config, {
    orderId: order.id,
    eventId: order.eventId,
    userId: order.userId,
    holderName: buyer.name,
    lines: items.map((i) => ({ tierId: i.tierId, quantity: i.quantity })),
  });

  if (!free) {
    // Money in: we hold the full total; the ticket part is owed to the organizer, the fee is ours.
    await postJournal(tx, {
      description: `Payment received for order ${order.id}`,
      eventId: order.eventId,
      orderId: order.id,
      lines: [
        { account: 'platform_clearing_asset', debitKobo: order.totalKobo },
        { account: 'organizer_payable_liability', creditKobo: order.subtotalKobo },
        ...(order.feeKobo > 0 ? [{ account: 'platform_fee_revenue' as const, creditKobo: order.feeKobo }] : []),
      ],
    });
  }

  after.add(() =>
    deps.notifier.notify(
      buyer.email,
      {
        subject: `Your tickets for ${event.title}`,
        paragraphs: [
          `Your order is confirmed: ${issued.length} ticket${issued.length === 1 ? '' : 's'} for ${event.title}.`,
          `${formatEventTime(event.startAt, event.timezone)} at ${event.venue}, ${event.city}.`,
          'Your QR tickets are in your account. Show them at the entrance.',
        ],
        action: { label: 'View your tickets', url: `${deps.config.appUrl}/tickets` },
      },
      `order-confirmed:${order.id}`,
    ),
  );
  return 'confirmed';
}

function sqlAdd(column: AnyColumn, delta: number) {
  return sql`${column} + ${delta}`;
}

/** Marks in-flight payment attempts abandoned when an order stops waiting for payment. */
export async function abandonOpenAttempts(tx: DbExecutor, orderId: string): Promise<void> {
  await tx
    .update(paymentAttempts)
    .set({ status: 'abandoned' })
    .where(sql`${paymentAttempts.orderId} = ${orderId} and ${paymentAttempts.status} in ('pending', 'processing')`);
}
