import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Order } from '@360events/shared';
import { events, scannerPins, tickets } from '../../db/schema';
import { createTestContext, get, post, TEST_ORIGIN, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { createAdmin, createEvent, createOrganizer, createUser, placeOrder, seedPolicies, type TestUser } from '../../testing/factory';
import { parseQrPayload, qrPayloadOf, signatureMatches, signTicket, type TicketView } from './tickets.service';

let ctx: TestContext;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  ctx.payments.transactions.clear();
  const admin = await createAdmin(ctx);
  await seedPolicies(ctx, admin.id);
  organizer = await createOrganizer(ctx);
  buyer = await createUser(ctx, { name: 'Fatima Abdullahi', email: 'fatima@example.com' });
});
afterAll(async () => {
  await ctx.close();
});

const code = (res: { json: <T>() => T }): string => res.json<{ error: { code: string } }>().error.code;

/** A confirmed purchase through the real order + payment endpoints. */
async function buyTickets(user: TestUser, eventId: string, tierId: string, quantity: number) {
  const order = (await placeOrder(ctx, user, eventId, [{ tierId, quantity }], quantity * 525_000)).json<{ order: Order }>().order;
  const reference = (await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, user.cookie)).json<{ reference: string }>().reference;
  ctx.payments.setTransaction(reference, { amountKobo: order.totalKobo });
  await get(ctx.app, `/api/v1/payments/verify?reference=${reference}`, user.cookie);
  return (await get(ctx.app, '/api/v1/tickets', user.cookie)).json<{ tickets: TicketView[] }>().tickets.filter((t) => t.ticket.eventId === eventId);
}

async function newPin(eventId: string, hoursValid = 24, user: TestUser = organizer): Promise<string> {
  const res = await post(ctx.app, `/api/v1/organizer/events/${eventId}/scanner-pins`, { label: 'Main gate', hoursValid }, user.cookie);
  expect(res.statusCode).toBe(201);
  return res.json<{ pin: string }>().pin;
}

async function scannerToken(eventId: string, pin: string): Promise<string> {
  const res = await post(ctx.app, '/api/v1/scanner/auth', { eventId, pin });
  expect(res.statusCode).toBe(200);
  return res.json<{ token: string }>().token;
}

const scan = (token: string | undefined, qr: string) =>
  ctx.app.inject({ method: 'POST', url: '/api/v1/scanner/check-in', payload: { code: qr }, headers: { origin: TEST_ORIGIN, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) } });

describe('ticket credentials', () => {
  it('parses and verifies the QR payload; any tampering fails', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const [view] = await buyTickets(buyer, event.id, tiers[0]!.id, 1);
    const qr = view!.qrPayload;
    expect(qr).toMatch(/^360E\.[A-Za-z0-9_-]{24}\.[0-9a-f]{24}$/);
    expect(qr.length).toBeLessThanOrEqual(64); // fits the scanner API limit and keeps the QR code small

    const parsed = parseQrPayload(qr)!;
    const [row] = await ctx.handle.db.select().from(tickets).where(eq(tickets.id, view!.ticket.id));
    expect(signatureMatches(ctx.config, row!, parsed.signaturePrefix)).toBe(true);
    expect(signatureMatches(ctx.config, row!, parsed.signaturePrefix.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')))).toBe(false);
    expect(signatureMatches(ctx.config, row!, parsed.signaturePrefix.slice(0, 8))).toBe(false); // truncated tag
    expect(signatureMatches({ ...ctx.config, keys: { ...ctx.config.keys, qr: Buffer.alloc(32, 1) } }, row!, parsed.signaturePrefix)).toBe(false); // different secret
    expect(signTicket(ctx.config, row!)).toBe(row!.signature);
    expect(qrPayloadOf(row!)).toBe(qr);

    for (const junk of ['', 'hello', '360E.abc.def', '360E..', 'XXXX.aaaaaaaaaaaaaaaaaaaaaaaa.' + 'a'.repeat(24), `360E.${'a'.repeat(24)}.zz`]) {
      expect(parseQrPayload(junk)).toBeNull();
    }
  });

  it('lists only the caller\'s tickets with event details and the QR payload', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { title: 'Detty Rave' });
    const mine = await buyTickets(buyer, event.id, tiers[0]!.id, 2);
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatchObject({ ticket: { holderName: 'Fatima Abdullahi', status: 'issued', tierName: tiers[0]!.name }, event: { title: 'Detty Rave', timezone: 'Africa/Lagos' } });
    const stranger = await createUser(ctx);
    expect((await get(ctx.app, '/api/v1/tickets', stranger.cookie)).json<{ tickets: unknown[] }>().tickets).toHaveLength(0);
    expect((await get(ctx.app, `/api/v1/tickets/${mine[0]!.ticket.id}`, stranger.cookie)).statusCode).toBe(404);
    expect((await get(ctx.app, `/api/v1/tickets/${mine[0]!.ticket.id}`, buyer.cookie)).statusCode).toBe(200);
    expect((await get(ctx.app, '/api/v1/tickets')).statusCode).toBe(401);
    expect((await get(ctx.app, '/api/v1/tickets?status=revoked', buyer.cookie)).json<{ tickets: unknown[] }>().tickets).toHaveLength(0);
  });
});

describe('scanner PINs', () => {
  it('are created per event by the owning organizer, shown once, and stored only as a keyed hash', async () => {
    const { event } = await createEvent(ctx, organizer.id);
    const res = await post(ctx.app, `/api/v1/organizer/events/${event.id}/scanner-pins`, { label: 'VIP gate', hoursValid: 12 }, organizer.cookie);
    const { pin, scannerPin } = res.json<{ pin: string; scannerPin: { id: string; revoked: boolean } }>();
    expect(pin).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(scannerPin.revoked).toBe(false);
    const [row] = await ctx.handle.db.select().from(scannerPins);
    expect(row?.pinHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(pin);

    const list = await get(ctx.app, `/api/v1/organizer/events/${event.id}/scanner-pins`, organizer.cookie);
    expect(JSON.stringify(list.json())).not.toContain(pin);
    expect(list.json<{ pins: unknown[] }>().pins).toHaveLength(1);

    const other = await createOrganizer(ctx);
    expect((await post(ctx.app, `/api/v1/organizer/events/${event.id}/scanner-pins`, { label: 'x', hoursValid: 1 }, other.cookie)).statusCode).toBe(404);
    expect((await get(ctx.app, `/api/v1/organizer/events/${event.id}/scanner-pins`, other.cookie)).statusCode).toBe(404);
    const draft = await createEvent(ctx, organizer.id, { status: 'draft' });
    expect(code(await post(ctx.app, `/api/v1/organizer/events/${draft.event.id}/scanner-pins`, { label: 'x', hoursValid: 1 }, organizer.cookie))).toBe('EVENT_NOT_SCANNABLE');
  });

  it('authenticate for their own event only, and stop working when revoked or expired', async () => {
    const a = await createEvent(ctx, organizer.id);
    const b = await createEvent(ctx, organizer.id);
    const pin = await newPin(a.event.id, 2);
    expect((await post(ctx.app, '/api/v1/scanner/auth', { eventId: b.event.id, pin })).statusCode).toBe(401); // PIN is bound to its event
    const lower = await post(ctx.app, '/api/v1/scanner/auth', { eventId: a.event.id, pin: pin.toLowerCase() });
    expect(lower.statusCode).toBe(200); // staff may type it in lowercase
    expect(lower.json<{ event: { title: string } }>().event.title).toBe('Lagos Live');

    ctx.clock.advance(3 * 3_600_000);
    expect((await post(ctx.app, '/api/v1/scanner/auth', { eventId: a.event.id, pin })).statusCode).toBe(401); // expired

    const fresh = await newPin(a.event.id, 24);
    const [row] = await ctx.handle.db.select().from(scannerPins).where(eq(scannerPins.label, 'Main gate'));
    const listed = await get(ctx.app, `/api/v1/organizer/events/${a.event.id}/scanner-pins`, organizer.cookie);
    const ids = listed.json<{ pins: { id: string }[] }>().pins.map((p) => p.id);
    expect(ids.length).toBe(2);
    for (const id of ids) {
      const del = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/organizer/events/${a.event.id}/scanner-pins/${id}`, headers: { origin: TEST_ORIGIN, cookie: `sid_360events=${organizer.cookie}` } });
      expect(del.statusCode).toBe(200);
    }
    expect((await post(ctx.app, '/api/v1/scanner/auth', { eventId: a.event.id, pin: fresh })).statusCode).toBe(401); // revoked
    expect(row).toBeDefined();
  });

  it('locks out PIN guessing per IP and event', async () => {
    const { event } = await createEvent(ctx, organizer.id);
    const pin = await newPin(event.id);
    for (let i = 0; i < 8; i += 1) expect((await post(ctx.app, '/api/v1/scanner/auth', { eventId: event.id, pin: 'WRONGPIN' })).statusCode).toBe(401);
    const locked = await post(ctx.app, '/api/v1/scanner/auth', { eventId: event.id, pin });
    expect(locked.statusCode).toBe(429);
    expect(code(locked)).toBe('SCANNER_LOCKED');
  });

  it('refuses events that are not open for scanning', async () => {
    const { event } = await createEvent(ctx, organizer.id);
    const pin = await newPin(event.id);
    await ctx.handle.db.update(events).set({ status: 'cancelled' }).where(eq(events.id, event.id));
    expect((await post(ctx.app, '/api/v1/scanner/auth', { eventId: event.id, pin })).statusCode).toBe(401);
  });
});

describe('check-in', () => {
  async function gate() {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const bought = await buyTickets(buyer, event.id, tiers[0]!.id, 2);
    const token = await scannerToken(event.id, await newPin(event.id));
    return { event, tiers, bought, token };
  }

  it('admits a valid ticket once and records who scanned it; a second scan is refused with the first time', async () => {
    const { bought, token } = await gate();
    const first = await scan(token, bought[0]!.qrPayload);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ holderName: 'Fatima Abdullahi', ticketId: bought[0]!.ticket.id });
    const [row] = await ctx.handle.db.select().from(tickets).where(eq(tickets.id, bought[0]!.ticket.id));
    expect(row).toMatchObject({ status: 'checked_in' });
    expect(row?.checkedInBy).toMatch(/^pin:/);

    const again = await scan(token, bought[0]!.qrPayload);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string; details: { checkedInAt: string } } }>().error).toMatchObject({ code: 'ALREADY_CHECKED_IN', details: { checkedInAt: row!.checkedInAt!.toISOString() } });
    expect((await scan(token, bought[1]!.qrPayload)).statusCode).toBe(200); // the other seat on the same order still works
  });

  it('is race-safe: eight phones scanning one QR at the same instant admit exactly one', async () => {
    const { bought, token } = await gate();
    const results = await Promise.all(Array.from({ length: 8 }, () => scan(token, bought[0]!.qrPayload)));
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409 && code(r) === 'ALREADY_CHECKED_IN')).toHaveLength(7);
  });

  it('rejects forged, tampered, malformed and other-event tickets', async () => {
    const { bought, token, tiers } = await gate();
    const qr = bought[0]!.qrPayload;
    const forged = qr.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a'));
    expect(code(await scan(token, forged))).toBe('INVALID_TICKET');
    expect(code(await scan(token, 'not-a-ticket'))).toBe('INVALID_TICKET');
    expect(code(await scan(token, `360E.${'z'.repeat(24)}.${'a'.repeat(24)}`))).toBe('INVALID_TICKET');

    const other = await createEvent(ctx, organizer.id, { title: 'Other Show' });
    const foreign = (await buyTickets(buyer, other.event.id, other.tiers[0]!.id, 1))[0]!;
    const wrong = await scan(token, foreign.qrPayload);
    expect(wrong.statusCode).toBe(409);
    expect(code(wrong)).toBe('WRONG_EVENT');
    expect((await ctx.handle.db.select().from(tickets).where(eq(tickets.id, foreign.ticket.id)))[0]?.status).toBe('issued');
    expect(tiers).toBeDefined();
  });

  it('refuses a revoked (refunded) ticket', async () => {
    const { bought, token } = await gate();
    await ctx.handle.db.update(tickets).set({ status: 'revoked', revokedReason: 'refund:rescheduled' }).where(eq(tickets.id, bought[0]!.ticket.id));
    const res = await scan(token, bought[0]!.qrPayload);
    expect(res.statusCode).toBe(409);
    expect(code(res)).toBe('TICKET_REVOKED');
  });

  it('needs a valid, unexpired scanner token; revoking the PIN cuts off a live session immediately', async () => {
    const { event, bought, token } = await gate();
    const qr = bought[0]!.qrPayload;
    expect((await scan(undefined, qr)).statusCode).toBe(401);
    expect((await scan('garbage', qr)).statusCode).toBe(401);
    const [payload, mac] = token.split('.');
    expect((await scan(`${Buffer.from('x:y:99999999999999').toString('base64url')}.${mac}`, qr)).statusCode).toBe(401);
    expect(payload).toBeDefined();

    const id = (await get(ctx.app, `/api/v1/organizer/events/${event.id}/scanner-pins`, organizer.cookie)).json<{ pins: { id: string }[] }>().pins[0]!.id;
    await ctx.app.inject({ method: 'DELETE', url: `/api/v1/organizer/events/${event.id}/scanner-pins/${id}`, headers: { origin: TEST_ORIGIN, cookie: `sid_360events=${organizer.cookie}` } });
    expect(code(await scan(token, qr))).toBe('INVALID_SCANNER_TOKEN');
  });

  it('a scanner token stops working after 12 hours', async () => {
    const { event, bought } = await gate();
    const token = await scannerToken(event.id, await newPin(event.id, 72));
    ctx.clock.advance(13 * 3_600_000);
    expect((await scan(token, bought[0]!.qrPayload)).statusCode).toBe(401);
  });

  it('keeps working for a suspended event (existing tickets are honoured) but not a cancelled one', async () => {
    const { event, bought, token } = await gate();
    await ctx.handle.db.update(events).set({ status: 'suspended' }).where(eq(events.id, event.id));
    expect((await scan(token, bought[0]!.qrPayload)).statusCode).toBe(200);
    await ctx.handle.db.update(events).set({ status: 'cancelled' }).where(eq(events.id, event.id));
    expect(code(await scan(token, bought[1]!.qrPayload))).toBe('EVENT_NOT_SCANNABLE');
  });
});

describe('attendee list', () => {
  it('shows the owning organizer holders and status with masked emails, and nobody else', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    await buyTickets(buyer, event.id, tiers[0]!.id, 2);
    const res = await get(ctx.app, `/api/v1/organizer/events/${event.id}/attendees`, organizer.cookie);
    const { attendees } = res.json<{ attendees: { holderName: string; buyerEmailMasked: string; status: string }[] }>();
    expect(attendees).toHaveLength(2);
    expect(attendees[0]).toMatchObject({ holderName: 'Fatima Abdullahi', buyerEmailMasked: 'f***@example.com', status: 'issued' });
    expect(res.body).not.toContain('fatima@example.com');
    const other = await createOrganizer(ctx);
    expect((await get(ctx.app, `/api/v1/organizer/events/${event.id}/attendees`, other.cookie)).statusCode).toBe(404);
  });
});
