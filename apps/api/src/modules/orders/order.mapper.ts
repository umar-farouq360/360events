import type { Order, OrderLineItem } from '@360events/shared';
import type { orderItems, orders } from '../../db/schema';

type OrderRow = typeof orders.$inferSelect;
type ItemRow = typeof orderItems.$inferSelect;

export function orderToDto(row: OrderRow, items: ItemRow[], eventTitle: string): Order {
  const lines: OrderLineItem[] = items.map((item) => ({
    tierId: item.tierId,
    tierName: item.tierName,
    quantity: item.quantity,
    unitPriceKobo: item.unitPriceKobo,
    lineSubtotalKobo: item.lineSubtotalKobo,
  }));
  return {
    id: row.id,
    userId: row.userId,
    eventId: row.eventId,
    eventTitle,
    items: lines,
    subtotalKobo: row.subtotalKobo,
    feeKobo: row.feeKobo,
    totalKobo: row.totalKobo,
    feeSnapshotId: row.feeSnapshotId,
    feePercentageBps: row.feePercentageBps,
    currency: 'NGN',
    status: row.status,
    paymentStatus: row.paymentStatus,
    refundStatus: row.refundStatus,
    refundedAmountKobo: row.refundedAmountKobo,
    reservationExpiresAt: row.reservationExpiresAt.toISOString(),
    ...(row.paymentGraceUntil === null ? {} : { paymentGraceUntil: row.paymentGraceUntil.toISOString() }),
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt.toISOString(),
    ...(row.confirmedAt === null ? {} : { confirmedAt: row.confirmedAt.toISOString() }),
  };
}
