import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, kobo, pk, timestamptz } from './columns';
import { feeConfigs } from './config';
import {
  orderStatusEnum,
  paymentAttemptStatusEnum,
  paymentProviderEnum,
  refundSummaryStatusEnum,
  ticketStatusEnum,
  webhookEventStatusEnum,
} from './enums';
import { events, ticketTiers } from './events';
import { users } from './identity';

export const orders = pgTable(
  'orders',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    subtotalKobo: kobo('subtotal_kobo').notNull(),
    feeKobo: kobo('fee_kobo').notNull(),
    totalKobo: kobo('total_kobo').notNull(),
    /** The exact fee policy row this order was priced with, so later fee changes never touch it. */
    feeSnapshotId: uuid('fee_snapshot_id')
      .notNull()
      .references(() => feeConfigs.id),
    feePercentageBps: integer('fee_percentage_bps').notNull(),
    currency: text('currency').notNull().default('NGN'),
    status: orderStatusEnum('status').notNull().default('pending'),
    paymentStatus: paymentAttemptStatusEnum('payment_status').notNull().default('pending'),
    refundStatus: refundSummaryStatusEnum('refund_status').notNull().default('none'),
    refundedAmountKobo: kobo('refunded_amount_kobo').notNull().default(0),
    reservationExpiresAt: timestamptz('reservation_expires_at').notNull(),
    paymentGraceUntil: timestamptz('payment_grace_until'),
    idempotencyKey: text('idempotency_key').notNull(),
    confirmedAt: timestamptz('confirmed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('orders_user_idempotency_key').on(t.userId, t.idempotencyKey),
    index('orders_user_id_idx').on(t.userId),
    index('orders_event_id_idx').on(t.eventId),
    // The expire-reservation worker scans pending orders by expiry.
    index('orders_status_reservation_idx').on(t.status, t.reservationExpiresAt),
    check('orders_amounts_chk', sql`${t.subtotalKobo} >= 0 AND ${t.feeKobo} >= 0`),
    check('orders_total_chk', sql`${t.totalKobo} = ${t.subtotalKobo} + ${t.feeKobo}`),
    check(
      'orders_refunded_chk',
      sql`${t.refundedAmountKobo} >= 0 AND ${t.refundedAmountKobo} <= ${t.totalKobo}`,
    ),
    check('orders_currency_chk', sql`${t.currency} = 'NGN'`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: pk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id),
    /** Snapshot: the tier may be renamed later, the receipt must not change. */
    tierName: text('tier_name').notNull(),
    quantity: integer('quantity').notNull(),
    unitPriceKobo: kobo('unit_price_kobo').notNull(),
    lineSubtotalKobo: kobo('line_subtotal_kobo').notNull(),
  },
  (t) => [
    index('order_items_order_id_idx').on(t.orderId),
    check('order_items_quantity_chk', sql`${t.quantity} > 0`),
    check('order_items_price_chk', sql`${t.unitPriceKobo} >= 0`),
    check(
      'order_items_line_chk',
      sql`${t.lineSubtotalKobo} = ${t.quantity} * ${t.unitPriceKobo}`,
    ),
  ],
);

export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: pk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    reference: text('reference').notNull().unique('payment_attempts_reference_key'),
    provider: paymentProviderEnum('provider').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    status: paymentAttemptStatusEnum('status').notNull().default('pending'),
    gatewayResponse: text('gateway_response'),
    verifiedAt: timestamptz('verified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('payment_attempts_order_id_idx').on(t.orderId),
    check('payment_attempts_amount_chk', sql`${t.amountKobo} >= 0`),
  ],
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: pk(),
    provider: paymentProviderEnum('provider').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    eventType: text('event_type').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    status: webhookEventStatusEnum('status').notNull().default('received'),
    processedAt: timestamptz('processed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    // Webhook deduplication: the same provider event can be delivered many times.
    unique('webhook_events_provider_event_key').on(t.provider, t.providerEventId),
  ],
);

export const tickets = pgTable(
  'tickets',
  {
    id: pk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    holderName: text('holder_name').notNull(),
    credentialCode: text('credential_code').notNull().unique('tickets_credential_code_key'),
    /** HMAC-SHA256 over the credential payload (Phase 4). */
    signature: text('signature').notNull(),
    status: ticketStatusEnum('status').notNull().default('issued'),
    checkedInAt: timestamptz('checked_in_at'),
    /** Scanner label or PIN id (a scanner is not necessarily a user account). */
    checkedInBy: text('checked_in_by'),
    revokedReason: text('revoked_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('tickets_order_id_idx').on(t.orderId),
    index('tickets_event_status_idx').on(t.eventId, t.status),
    index('tickets_user_id_idx').on(t.userId),
  ],
);

export const scannerPins = pgTable(
  'scanner_pins',
  {
    id: pk(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    label: text('label').notNull(),
    /** Only the hash is stored; the 8-char PIN is shown to the organizer exactly once. */
    pinHash: text('pin_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    revokedAt: timestamptz('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('scanner_pins_event_id_idx').on(t.eventId),
    unique('scanner_pins_event_hash_key').on(t.eventId, t.pinHash),
  ],
);
