import type { EventChangeRequest, EventItem, TicketTier } from '@360events/shared';
import type { eventChangeRequests, events, ticketTiers } from '../../db/schema';

type EventRow = typeof events.$inferSelect;
type TierRow = typeof ticketTiers.$inferSelect;
type ChangeRequestRow = typeof eventChangeRequests.$inferSelect;

export function tierToDto(row: TierRow): TicketTier {
  return {
    id: row.id,
    eventId: row.eventId,
    name: row.name,
    description: row.description,
    priceKobo: row.priceKobo,
    capacity: row.capacity,
    soldCount: row.soldCount,
    reservedCount: row.reservedCount,
    maxPerOrder: row.maxPerOrder,
    salesStartAt: row.salesStartAt.toISOString(),
    salesEndAt: row.salesEndAt.toISOString(),
    isActive: row.isActive,
  };
}

export function eventToDto(row: EventRow, organizerName: string, tiers: TierRow[]): EventItem {
  return {
    id: row.id,
    organizerId: row.organizerId,
    organizerName,
    title: row.title,
    slug: row.slug,
    description: row.description,
    faq: row.faq,
    category: row.category,
    city: row.city,
    venue: row.venue,
    timezone: row.timezone,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    coverImage: row.coverImageUrl ?? '',
    status: row.status,
    ...(row.reviewNote === null ? {} : { reviewNote: row.reviewNote }),
    ...(row.suspensionReason === null ? {} : { suspensionReason: row.suspensionReason }),
    ...(row.suspendedAt === null ? {} : { suspendedAt: row.suspendedAt.toISOString() }),
    ...(row.rescheduledAt === null ? {} : { rescheduledAt: row.rescheduledAt.toISOString() }),
    ...(row.rescheduleRefundDeadline === null ? {} : { rescheduleRefundDeadline: row.rescheduleRefundDeadline.toISOString() }),
    tiers: [...tiers].sort((a, b) => a.priceKobo - b.priceKobo || a.name.localeCompare(b.name)).map(tierToDto),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function changeRequestToDto(row: ChangeRequestRow): EventChangeRequest {
  return {
    id: row.id,
    eventId: row.eventId,
    organizerId: row.organizerId,
    type: row.type,
    reason: row.reason,
    ...(row.proposedStartAt === null ? {} : { proposedStartAt: row.proposedStartAt.toISOString() }),
    ...(row.proposedEndAt === null ? {} : { proposedEndAt: row.proposedEndAt.toISOString() }),
    ...(row.proposedVenue === null ? {} : { proposedVenue: row.proposedVenue }),
    ...(row.proposedCity === null ? {} : { proposedCity: row.proposedCity }),
    status: row.status,
    ...(row.reviewedBy === null ? {} : { reviewedBy: row.reviewedBy }),
    ...(row.reviewedAt === null ? {} : { reviewedAt: row.reviewedAt.toISOString() }),
    createdAt: row.createdAt.toISOString(),
  };
}

/** "Sat 14 Jun 2030, 7:00 pm" in the event's own time zone, never the server's. */
export function formatEventTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date);
}

export function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base === '' ? 'event' : base;
}
