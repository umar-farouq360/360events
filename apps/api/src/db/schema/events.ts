import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, kobo, pk, timestamptz } from './columns';
import {
  changeRequestStatusEnum,
  changeRequestTypeEnum,
  eventCategoryEnum,
  eventCityEnum,
  eventStatusEnum,
} from './enums';
import { users } from './identity';

export const events = pgTable(
  'events',
  {
    id: pk(),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    slug: text('slug').notNull().unique('events_slug_key'),
    description: text('description').notNull().default(''),
    faq: text('faq').notNull().default(''),
    category: eventCategoryEnum('category').notNull(),
    city: eventCityEnum('city').notNull(),
    venue: text('venue').notNull(),
    /** IANA zone. Server-rendered times (emails, tickets) must be formatted in this zone. */
    timezone: text('timezone').notNull().default('Africa/Lagos'),
    startAt: timestamptz('start_at').notNull(),
    endAt: timestamptz('end_at').notNull(),
    coverImageUrl: text('cover_image_url'),
    status: eventStatusEnum('status').notNull().default('draft'),
    reviewNote: text('review_note'),
    suspensionReason: text('suspension_reason'),
    suspendedAt: timestamptz('suspended_at'),
    rescheduledAt: timestamptz('rescheduled_at'),
    rescheduleRefundDeadline: timestamptz('reschedule_refund_deadline'),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('events_organizer_id_idx').on(t.organizerId),
    index('events_status_start_at_idx').on(t.status, t.startAt),
    check('events_time_order_chk', sql`${t.endAt} > ${t.startAt}`),
  ],
);

export const ticketTiers = pgTable(
  'ticket_tiers',
  {
    id: pk(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    priceKobo: kobo('price_kobo').notNull(),
    capacity: integer('capacity').notNull(),
    soldCount: integer('sold_count').notNull().default(0),
    reservedCount: integer('reserved_count').notNull().default(0),
    /** Defaults to DEFAULT_PER_ORDER_LIMIT (10). The upper bound is enforced in the order module. */
    maxPerOrder: integer('max_per_order').notNull().default(10),
    salesStartAt: timestamptz('sales_start_at').notNull(),
    salesEndAt: timestamptz('sales_end_at').notNull(),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [
    index('ticket_tiers_event_id_idx').on(t.eventId),
    unique('ticket_tiers_event_name_key').on(t.eventId, t.name),
    // The oversell guard of last resort: even a buggy query cannot sell past capacity.
    check(
      'ticket_tiers_inventory_chk',
      sql`${t.soldCount} >= 0 AND ${t.reservedCount} >= 0 AND ${t.soldCount} + ${t.reservedCount} <= ${t.capacity}`,
    ),
    check('ticket_tiers_price_chk', sql`${t.priceKobo} >= 0`),
    check('ticket_tiers_capacity_chk', sql`${t.capacity} >= 0`),
    check('ticket_tiers_max_per_order_chk', sql`${t.maxPerOrder} >= 1`),
    check('ticket_tiers_sales_window_chk', sql`${t.salesEndAt} > ${t.salesStartAt}`),
  ],
);

export const eventChangeRequests = pgTable(
  'event_change_requests',
  {
    id: pk(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => users.id),
    type: changeRequestTypeEnum('type').notNull(),
    reason: text('reason').notNull(),
    proposedStartAt: timestamptz('proposed_start_at'),
    proposedEndAt: timestamptz('proposed_end_at'),
    proposedVenue: text('proposed_venue'),
    proposedCity: eventCityEnum('proposed_city'),
    status: changeRequestStatusEnum('status').notNull().default('pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    reviewedAt: timestamptz('reviewed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('event_change_requests_event_id_idx').on(t.eventId),
    index('event_change_requests_status_idx').on(t.status),
  ],
);
