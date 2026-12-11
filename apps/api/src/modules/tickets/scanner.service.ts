import { randomInt } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { CreateScannerPinInput, ScannerAuthInput, ScannerPin } from '@360events/shared';
import { events, scannerPins, ticketTiers, tickets, users } from '../../db/schema';
import { recordAudit, type RequestContext } from '../../lib/audit';
import { hmacSha256Hex, safeEqual } from '../../lib/crypto';
import { AppError, conflict, forbidden, notFound, tooManyRequests } from '../../lib/errors';
import { FailureLimiter } from '../../lib/failure-limiter';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import { parseQrPayload, signatureMatches } from './tickets.service';

/** No 0/O/1/I/L: gate staff read these aloud and type them on a phone in the dark. */
const PIN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PIN_LENGTH = 8;
const TOKEN_MAX_TTL_MS = 12 * 3_600_000;
const SCANNABLE_STATUSES = ['approved', 'published', 'suspended'];

export interface ScannerSession {
  token: string;
  expiresAt: string;
  event: { id: string; title: string; startAt: string; venue: string; timezone: string };
}

export interface CheckInResult {
  ticketId: string;
  holderName: string;
  tierName: string;
  checkedInAt: string;
}

const encode = (value: string): string => Buffer.from(value, 'utf8').toString('base64url');
const decode = (value: string): string => Buffer.from(value, 'base64url').toString('utf8');

export class ScannerService {
  private readonly pinLimiter: FailureLimiter;
  private readonly eventPinLimiter: FailureLimiter;

  constructor(
    private readonly deps: ServiceDeps,
    limiters?: { pin?: FailureLimiter; eventPin?: FailureLimiter },
  ) {
    // Per (event, IP): a few mistyped PINs are normal; guessing is not. Per event: stops distributed guessing.
    this.pinLimiter = limiters?.pin ?? new FailureLimiter(8, 15 * 60_000, deps.now);
    this.eventPinLimiter = limiters?.eventPin ?? new FailureLimiter(60, 15 * 60_000, deps.now);
  }

  private get db() {
    return this.deps.db;
  }

  private pinHash(eventId: string, pin: string): string {
    return hmacSha256Hex(this.deps.config.keys.hmac, `scanner-pin:${eventId}:${pin.toUpperCase()}`);
  }

  private async ownedEvent(user: AuthUser, eventId: string) {
    if (!user.roles.includes('organizer')) throw forbidden('NOT_AN_ORGANIZER', 'Organizer access is required.');
    const [event] = await this.db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (event === undefined || event.organizerId !== user.id) throw notFound('Event not found.');
    return event;
  }

  /* ───────────── organizer: PIN management ───────────── */

  async createPin(user: AuthUser, eventId: string, input: CreatePinInput, ctx: RequestContext): Promise<{ pin: string; scannerPin: ScannerPin }> {
    if (user.organizerStatus !== 'active') throw forbidden('ORGANIZER_SUSPENDED', 'Your organizer account is suspended.');
    const event = await this.ownedEvent(user, eventId);
    if (!SCANNABLE_STATUSES.includes(event.status)) throw conflict('EVENT_NOT_SCANNABLE', 'Scanner PINs can only be created for approved or published events.');

    const pin = Array.from({ length: PIN_LENGTH }, () => PIN_ALPHABET[randomInt(PIN_ALPHABET.length)]).join('');
    const expiresAt = new Date(Math.min(this.deps.now() + input.hoursValid * 3_600_000, event.endAt.getTime() + 24 * 3_600_000));
    const [row] = await this.db.insert(scannerPins).values({ eventId, label: input.label, pinHash: this.pinHash(eventId, pin), expiresAt, createdBy: user.id }).returning();
    if (row === undefined) throw new Error('pin insert failed');
    await recordAudit(this.db, { actorId: user.id, actorLabel: 'organizer', action: 'scanner_pin.created', entityType: 'event', entityId: eventId, newState: { pinId: row.id, label: input.label } }, ctx);
    // The raw PIN is returned exactly once; only its keyed hash is stored.
    return { pin, scannerPin: this.toDto(row) };
  }

  private toDto(row: typeof scannerPins.$inferSelect): ScannerPin {
    return {
      id: row.id,
      eventId: row.eventId,
      label: row.label,
      expiresAt: row.expiresAt.toISOString(),
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      revoked: row.revokedAt !== null,
    };
  }

  async listPins(user: AuthUser, eventId: string): Promise<ScannerPin[]> {
    await this.ownedEvent(user, eventId);
    const rows = await this.db.select().from(scannerPins).where(eq(scannerPins.eventId, eventId)).orderBy(desc(scannerPins.createdAt));
    return rows.map((row) => this.toDto(row));
  }

  async revokePin(user: AuthUser, eventId: string, pinId: string, ctx: RequestContext): Promise<void> {
    await this.ownedEvent(user, eventId);
    const revoked = await this.db
      .update(scannerPins)
      .set({ revokedAt: new Date(this.deps.now()) })
      .where(and(eq(scannerPins.id, pinId), eq(scannerPins.eventId, eventId), isNull(scannerPins.revokedAt)))
      .returning({ id: scannerPins.id });
    if (revoked.length === 0) throw notFound('PIN not found or already revoked.');
    await recordAudit(this.db, { actorId: user.id, actorLabel: 'organizer', action: 'scanner_pin.revoked', entityType: 'event', entityId: eventId, newState: { pinId } }, ctx);
  }

  /* ───────────── gate staff: authenticate + check in ───────────── */

  private signToken(payload: string): string {
    return `${encode(payload)}.${hmacSha256Hex(this.deps.config.keys.hmac, `scanner-token:${payload}`)}`;
  }

  async authenticate(input: ScannerAuthInput, ctx: RequestContext): Promise<ScannerSession> {
    const ipKey = `${input.eventId}:${ctx.ip}`;
    if (this.pinLimiter.isLocked(ipKey) || this.eventPinLimiter.isLocked(input.eventId)) {
      throw tooManyRequests('SCANNER_LOCKED', 'Too many incorrect PINs. Wait a few minutes and try again.');
    }
    const invalid = new AppError('INVALID_SCANNER_PIN', 'That PIN is not valid for this event.', 401);

    const [event] = await this.db.select().from(events).where(eq(events.id, input.eventId)).limit(1);
    const hash = this.pinHash(input.eventId, input.pin);
    const [pin] = await this.db
      .select()
      .from(scannerPins)
      .where(and(eq(scannerPins.eventId, input.eventId), eq(scannerPins.pinHash, hash), isNull(scannerPins.revokedAt), gt(scannerPins.expiresAt, new Date(this.deps.now()))))
      .limit(1);

    if (event === undefined || pin === undefined || !SCANNABLE_STATUSES.includes(event.status)) {
      this.pinLimiter.recordFailure(ipKey);
      this.eventPinLimiter.recordFailure(input.eventId);
      throw invalid;
    }
    this.pinLimiter.reset(ipKey);

    const expires = Math.min(pin.expiresAt.getTime(), this.deps.now() + TOKEN_MAX_TTL_MS);
    return {
      token: this.signToken(`${pin.id}:${event.id}:${expires}`),
      expiresAt: new Date(expires).toISOString(),
      event: { id: event.id, title: event.title, startAt: event.startAt.toISOString(), venue: event.venue, timezone: event.timezone },
    };
  }

  /** Verifies the token's MAC and expiry, then re-checks the PIN in the database so revocation is immediate. */
  private async resolveToken(token: string): Promise<{ eventId: string; pinId: string }> {
    const reject = new AppError('INVALID_SCANNER_TOKEN', 'Scanner session expired. Enter the PIN again.', 401);
    const [encoded, mac] = token.split('.');
    if (encoded === undefined || mac === undefined) throw reject;
    let payload: string;
    try {
      payload = decode(encoded);
    } catch {
      throw reject;
    }
    if (!safeEqual(hmacSha256Hex(this.deps.config.keys.hmac, `scanner-token:${payload}`), mac)) throw reject;
    const [pinId, eventId, expires] = payload.split(':');
    if (pinId === undefined || eventId === undefined || Number(expires) <= this.deps.now()) throw reject;

    const [pin] = await this.db
      .select({ id: scannerPins.id })
      .from(scannerPins)
      .where(and(eq(scannerPins.id, pinId), eq(scannerPins.eventId, eventId), isNull(scannerPins.revokedAt), gt(scannerPins.expiresAt, new Date(this.deps.now()))))
      .limit(1);
    if (pin === undefined) throw reject;
    return { eventId, pinId };
  }

  /**
   * §10: the ticket is verified cryptographically, must belong to THIS event, and is redeemed with a single
   * conditional UPDATE, so two phones scanning the same QR at the same instant cannot both be admitted.
   */
  async checkIn(token: string, rawCode: string): Promise<CheckInResult> {
    const { eventId, pinId } = await this.resolveToken(token);
    const [event] = await this.db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (event === undefined || !SCANNABLE_STATUSES.includes(event.status)) throw conflict('EVENT_NOT_SCANNABLE', 'This event is not open for check-in.');

    const parsed = parseQrPayload(rawCode);
    const invalid = new AppError('INVALID_TICKET', 'This is not a valid 360Events ticket.', 422);
    if (parsed === null) throw invalid;
    const [ticket] = await this.db.select().from(tickets).where(eq(tickets.credentialCode, parsed.credentialCode)).limit(1);
    if (ticket === undefined || !signatureMatches(this.deps.config, ticket, parsed.signaturePrefix)) throw invalid;
    if (ticket.eventId !== eventId) throw new AppError('WRONG_EVENT', 'This ticket is for a different event.', 409);

    const [redeemed] = await this.db
      .update(tickets)
      .set({ status: 'checked_in', checkedInAt: new Date(this.deps.now()), checkedInBy: `pin:${pinId}` })
      .where(and(eq(tickets.id, ticket.id), eq(tickets.status, 'issued')))
      .returning();
    if (redeemed === undefined) {
      const [current] = await this.db.select().from(tickets).where(eq(tickets.id, ticket.id)).limit(1);
      if (current?.status === 'checked_in') {
        throw new AppError('ALREADY_CHECKED_IN', 'This ticket was already used.', 409, { checkedInAt: current.checkedInAt?.toISOString() });
      }
      throw new AppError('TICKET_REVOKED', 'This ticket is no longer valid (refunded or revoked).', 409);
    }
    const [tier] = await this.db.select({ name: ticketTiers.name }).from(ticketTiers).where(eq(ticketTiers.id, ticket.tierId)).limit(1);
    return { ticketId: redeemed.id, holderName: redeemed.holderName, tierName: tier?.name ?? '', checkedInAt: (redeemed.checkedInAt ?? new Date(this.deps.now())).toISOString() };
  }

  /* ───────────── organizer: attendee list ───────────── */

  async attendees(user: AuthUser, eventId: string) {
    await this.ownedEvent(user, eventId);
    const rows = await this.db
      .select({ ticket: tickets, tierName: ticketTiers.name, buyerEmail: users.email })
      .from(tickets)
      .innerJoin(ticketTiers, eq(ticketTiers.id, tickets.tierId))
      .innerJoin(users, eq(users.id, tickets.userId))
      .where(eq(tickets.eventId, eventId))
      .orderBy(tickets.createdAt);
    // Buyer email is shown masked: organizers need to recognise a guest, not harvest an email list.
    return rows.map((r) => ({
      ticketId: r.ticket.id,
      holderName: r.ticket.holderName,
      tierName: r.tierName,
      status: r.ticket.status,
      checkedInAt: r.ticket.checkedInAt?.toISOString() ?? null,
      buyerEmailMasked: r.buyerEmail.replace(/^(.).*(@.*)$/, '$1***$2'),
    }));
  }
}

type CreatePinInput = CreateScannerPinInput;
