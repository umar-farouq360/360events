import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Ticket, TicketStatus } from '@360events/shared';
import type { AppConfig } from '../../config';
import { events, ticketTiers, tickets } from '../../db/schema';
import type { DbExecutor } from '../../lib/audit';
import { hmacSha256Hex, randomToken, safeEqual } from '../../lib/crypto';
import { notFound } from '../../lib/errors';
import type { ServiceDeps } from '../deps';

type TicketRow = typeof tickets.$inferSelect;

const QR_PREFIX = '360E';
const QR_SIGNATURE_CHARS = 24;

/** Full HMAC-SHA256 over the ticket identity. Rotating QR_SIGNING_SECRET invalidates every ticket. */
export function signTicket(config: AppConfig, ticket: { id: string; eventId: string; credentialCode: string }): string {
  return hmacSha256Hex(config.keys.qr, `ticket:${ticket.id}|${ticket.eventId}|${ticket.credentialCode}`);
}

/** What the QR image encodes: short enough to scan quickly, with a 96-bit authentication tag. */
export function qrPayloadOf(ticket: { credentialCode: string; signature: string }): string {
  return `${QR_PREFIX}.${ticket.credentialCode}.${ticket.signature.slice(0, QR_SIGNATURE_CHARS)}`;
}

export function parseQrPayload(raw: string): { credentialCode: string; signaturePrefix: string } | null {
  const parts = raw.trim().split('.');
  const [prefix, credentialCode, signaturePrefix] = parts;
  if (parts.length !== 3 || prefix !== QR_PREFIX || credentialCode === undefined || signaturePrefix === undefined) return null;
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(credentialCode) || !/^[0-9a-f]+$/.test(signaturePrefix)) return null;
  return { credentialCode, signaturePrefix };
}

/** Does the presented signature match what we would have issued for this ticket? Constant time. */
export function signatureMatches(config: AppConfig, ticket: TicketRow, signaturePrefix: string): boolean {
  if (signaturePrefix.length < QR_SIGNATURE_CHARS) return false;
  const expected = signTicket(config, ticket).slice(0, signaturePrefix.length);
  return safeEqual(expected, signaturePrefix);
}

export interface IssueInput {
  orderId: string;
  eventId: string;
  userId: string;
  holderName: string;
  lines: { tierId: string; quantity: number }[];
}

/**
 * Issues one ticket per purchased seat inside the caller's transaction. The caller holds the order row
 * lock and has just moved the order to confirmed, so this runs at most once per order; the count check
 * is a second line of defence against a double-issue bug.
 */
export async function issueTickets(executor: DbExecutor, config: AppConfig, input: IssueInput): Promise<TicketRow[]> {
  const existing = await executor.select({ id: tickets.id }).from(tickets).where(eq(tickets.orderId, input.orderId)).limit(1);
  if (existing.length > 0) throw new Error(`Tickets were already issued for order ${input.orderId}`);

  const rows = input.lines.flatMap((line) =>
    Array.from({ length: line.quantity }, () => {
      const id = randomUUID();
      const credentialCode = randomToken(18);
      return {
        id,
        orderId: input.orderId,
        eventId: input.eventId,
        tierId: line.tierId,
        userId: input.userId,
        holderName: input.holderName,
        credentialCode,
        signature: signTicket(config, { id, eventId: input.eventId, credentialCode }),
      };
    }),
  );
  return executor.insert(tickets).values(rows).returning();
}

export interface TicketView {
  ticket: Ticket;
  qrPayload: string;
  event: { title: string; startAt: string; endAt: string; venue: string; city: string; timezone: string; status: string };
}

export class TicketsService {
  constructor(private readonly deps: ServiceDeps) {}

  private toTicket(row: TicketRow, tierName: string): Ticket {
    return {
      id: row.id,
      orderId: row.orderId,
      eventId: row.eventId,
      tierId: row.tierId,
      tierName,
      userId: row.userId,
      holderName: row.holderName,
      credentialCode: row.credentialCode,
      signature: row.signature,
      status: row.status,
      ...(row.checkedInAt === null ? {} : { checkedInAt: row.checkedInAt.toISOString() }),
      ...(row.checkedInBy === null ? {} : { checkedInBy: row.checkedInBy }),
      ...(row.revokedReason === null ? {} : { revokedReason: row.revokedReason }),
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async views(rows: TicketRow[]): Promise<TicketView[]> {
    if (rows.length === 0) return [];
    const [tiers, evs] = await Promise.all([
      this.deps.db.select().from(ticketTiers).where(inArray(ticketTiers.id, [...new Set(rows.map((r) => r.tierId))])),
      this.deps.db.select().from(events).where(inArray(events.id, [...new Set(rows.map((r) => r.eventId))])),
    ]);
    return rows.map((row) => {
      const event = evs.find((e) => e.id === row.eventId);
      if (event === undefined) throw new Error('ticket without event');
      return {
        ticket: this.toTicket(row, tiers.find((t) => t.id === row.tierId)?.name ?? ''),
        qrPayload: qrPayloadOf(row),
        event: {
          title: event.title,
          startAt: event.startAt.toISOString(),
          endAt: event.endAt.toISOString(),
          venue: event.venue,
          city: event.city,
          timezone: event.timezone,
          status: event.status,
        },
      };
    });
  }

  async listMine(userId: string, status?: TicketStatus): Promise<TicketView[]> {
    const rows = await this.deps.db
      .select()
      .from(tickets)
      .where(and(eq(tickets.userId, userId), status === undefined ? undefined : eq(tickets.status, status)))
      .orderBy(desc(tickets.createdAt));
    return this.views(rows);
  }

  async getMine(userId: string, ticketId: string): Promise<TicketView> {
    const [row] = await this.deps.db.select().from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.userId, userId))).limit(1);
    if (row === undefined) throw notFound('Ticket not found.');
    const [view] = await this.views([row]);
    if (view === undefined) throw notFound('Ticket not found.');
    return view;
  }
}
