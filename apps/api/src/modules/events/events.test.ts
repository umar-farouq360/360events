import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { EventItem } from '@360events/shared';
import { auditLogs, events, orders, ticketTiers } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { createAdmin, createEvent, createOrganizer, createUser, seedPolicies, stepUp, type TestUser } from '../../testing/factory';

let ctx: TestContext;
let admin: TestUser;
let organizer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  admin = await createAdmin(ctx);
  organizer = await createOrganizer(ctx);
});
afterAll(async () => {
  await ctx.close();
});

const hours = (n: number): string => new Date(ctx.clock.now() + n * 3_600_000).toISOString();

const eventBody = (overrides: Record<string, unknown> = {}) => ({
  title: 'Lagos Afrobeats Live',
  description: 'A night of live Afrobeats and Amapiano in Victoria Island.',
  faq: 'Doors open at 6pm.',
  category: 'Music',
  city: 'Lagos',
  venue: 'Landmark Centre',
  startAt: hours(24 * 30),
  endAt: hours(24 * 30 + 6),
  tiers: [
    { name: 'Regular', priceKobo: 500_000, capacity: 100, salesStartAt: hours(-1), salesEndAt: hours(24 * 30 + 4) },
    { name: 'VIP', priceKobo: 2_500_000, capacity: 20, salesStartAt: hours(-1), salesEndAt: hours(24 * 30 + 4) },
  ],
  ...overrides,
});

const api = {
  create: (body: unknown, user: TestUser = organizer) => post(ctx.app, '/api/v1/organizer/events', body, user.cookie),
  patch: (id: string, body: unknown, user: TestUser = organizer) =>
    ctx.app.inject({ method: 'PATCH', url: `/api/v1/organizer/events/${id}`, payload: body as Record<string, unknown>, headers: { origin: 'http://localhost:3000', cookie: `sid_360events=${user.cookie}` } }),
  act: (id: string, action: string, body: unknown = {}, user: TestUser = organizer) => post(ctx.app, `/api/v1/organizer/events/${id}/${action}`, body, user.cookie),
  review: (id: string, body: unknown, user: TestUser = admin) => post(ctx.app, `/api/v1/admin/events/${id}/review`, body, user.cookie),
};

async function createDraft(overrides: Record<string, unknown> = {}): Promise<EventItem> {
  const res = await api.create(eventBody(overrides));
  expect(res.statusCode).toBe(201);
  return res.json<{ event: EventItem }>().event;
}

/** draft → submitted → approved (→ published) through the real endpoints. */
async function approved(publish = false): Promise<EventItem> {
  const draft = await createDraft();
  expect((await api.act(draft.id, 'submit')).statusCode).toBe(200);
  expect((await api.review(draft.id, { decision: 'approved' })).statusCode).toBe(200);
  if (publish) expect((await api.act(draft.id, 'publish')).statusCode).toBe(200);
  return draft;
}

describe('creating events', () => {
  it('creates a draft with tiers, a unique slug and zero counts', async () => {
    const event = await createDraft();
    expect(event).toMatchObject({ status: 'draft', organizerId: organizer.id, city: 'Lagos', timezone: 'Africa/Lagos' });
    expect(event.slug).toMatch(/^lagos-afrobeats-live-[0-9a-f]{6}$/);
    expect(event.tiers.map((t) => [t.name, t.soldCount, t.reservedCount])).toEqual([['Regular', 0, 0], ['VIP', 0, 0]]);
    const second = await createDraft();
    expect(second.slug).not.toBe(event.slug);
  });

  it('requires organizer access; suspended organizers cannot create', async () => {
    const customer = await createUser(ctx);
    expect((await api.create(eventBody(), customer)).json<{ error: { code: string } }>().error.code).toBe('NOT_AN_ORGANIZER');
    expect((await post(ctx.app, '/api/v1/organizer/events', eventBody())).statusCode).toBe(401);
    const suspended = await createOrganizer(ctx, { organizerStatus: 'suspended' });
    expect((await api.create(eventBody(), suspended)).json<{ error: { code: string } }>().error.code).toBe('ORGANIZER_SUSPENDED');
  });

  it('rejects bad schedules, tier windows and duplicate tier names', async () => {
    expect((await api.create(eventBody({ startAt: hours(-5), endAt: hours(5) }))).json<{ error: { code: string } }>().error.code).toBe('EVENT_IN_PAST');
    expect((await api.create(eventBody({ endAt: hours(24 * 30 - 1) }))).statusCode).toBe(400);
    const lateSales = eventBody({ tiers: [{ name: 'Late', priceKobo: 100, capacity: 1, salesStartAt: hours(-1), salesEndAt: hours(24 * 31) }] });
    expect((await api.create(lateSales)).json<{ error: { code: string } }>().error.code).toBe('INVALID_TIER_WINDOW');
    const dupes = eventBody({ tiers: [eventBody().tiers[0], { ...eventBody().tiers[0], name: ' regular ' }] });
    expect((await api.create(dupes)).json<{ error: { code: string } }>().error.code).toBe('DUPLICATE_TIER_NAME');
    expect(await ctx.handle.db.select().from(events)).toHaveLength(0);
  });

  it('only accepts cover images served from the organizer\'s own media path when R2 is configured', async () => {
    const mediaCtx = await createTestContext({ config: { r2: { accountId: 'a', accessKeyId: 'k', secretAccessKey: 's', kycBucket: 'kyc', mediaBucket: 'media', mediaPublicUrl: 'https://media.test' } } });
    try {
      const owner = await createOrganizer(mediaCtx);
      const base = { ...eventBody(), tiers: eventBody().tiers };
      const bad = await post(mediaCtx.app, '/api/v1/organizer/events', { ...base, coverImage: 'https://evil.test/x.png' }, owner.cookie);
      expect(bad.json<{ error: { code: string } }>().error.code).toBe('INVALID_COVER_IMAGE');
      const good = await post(mediaCtx.app, '/api/v1/organizer/events', { ...base, startAt: new Date(mediaCtx.clock.now() + 30 * 86_400_000).toISOString(), endAt: new Date(mediaCtx.clock.now() + 30 * 86_400_000 + 6 * 3_600_000).toISOString(), tiers: [{ name: 'A', priceKobo: 100, capacity: 5, salesStartAt: new Date(mediaCtx.clock.now() - 1000).toISOString(), salesEndAt: new Date(mediaCtx.clock.now() + 3600_000).toISOString() }], coverImage: `https://media.test/events/${owner.id}/pic.png` }, owner.cookie);
      expect(good.statusCode).toBe(201);
    } finally {
      await mediaCtx.close();
    }
  });
});

describe('organizer isolation', () => {
  it('shows an organizer only their own events, with the same 404 for missing and foreign ones', async () => {
    const mine = await createDraft();
    const other = await createOrganizer(ctx);
    expect((await get(ctx.app, `/api/v1/organizer/events/${mine.id}`, other.cookie)).statusCode).toBe(404);
    expect((await get(ctx.app, `/api/v1/organizer/events/00000000-0000-4000-8000-000000000000`, other.cookie)).statusCode).toBe(404);
    expect((await api.patch(mine.id, { title: 'Hijacked' }, other)).statusCode).toBe(404);
    expect((await api.act(mine.id, 'submit', {}, other)).statusCode).toBe(404);
    const theirs = await get(ctx.app, '/api/v1/organizer/events', other.cookie);
    expect(theirs.json<{ events: unknown[] }>().events).toHaveLength(0);
    expect((await get(ctx.app, `/api/v1/organizer/events/${mine.id}`, organizer.cookie)).statusCode).toBe(200);
  });
});

describe('editing', () => {
  it('lets a draft be fully edited, replacing its tiers', async () => {
    const draft = await createDraft();
    const res = await api.patch(draft.id, { title: 'Renamed Show', tiers: [{ name: 'Only', priceKobo: 100_000, capacity: 5, salesStartAt: hours(-1), salesEndAt: hours(24) }] });
    expect(res.statusCode).toBe(200);
    const { event } = res.json<{ event: EventItem }>();
    expect(event.title).toBe('Renamed Show');
    // Omitted fields are untouched (regression: Zod defaults used to reset faq/timezone on every PATCH).
    expect(event.faq).toBe('Doors open at 6pm.');
    expect(event.timezone).toBe('Africa/Lagos');
    expect(event.tiers.map((t) => t.name)).toEqual(['Only']);
    expect((await api.patch(draft.id, {})).json<{ error: { code: string } }>().error.code).toBe('NOTHING_TO_UPDATE');
  });

  it('after approval allows only description/FAQ/cover edits (DEC-012); risky fields need a request', async () => {
    const event = await approved(true);
    const ok = await api.patch(event.id, { description: 'Updated description with parking details.' });
    expect(ok.statusCode).toBe(200);
    const risky = await api.patch(event.id, { venue: 'Elsewhere', title: 'New Title' });
    expect(risky.statusCode).toBe(409);
    expect(risky.json<{ error: { code: string; details: { fields: string[] } } }>().error).toMatchObject({ code: 'REQUIRES_REVIEW', details: { fields: ['title', 'venue'] } });
    const tiers = await api.patch(event.id, { tiers: eventBody().tiers });
    expect(tiers.json<{ error: { code: string } }>().error.code).toBe('REQUIRES_REVIEW');
  });

  it('locks events that are pending review', async () => {
    const draft = await createDraft();
    await api.act(draft.id, 'submit');
    expect((await api.patch(draft.id, { title: 'Sneaky edit' })).json<{ error: { code: string } }>().error.code).toBe('EVENT_LOCKED');
  });
});

describe('review workflow and public visibility', () => {
  it('keeps events private until published, and exposes them by id or slug afterwards', async () => {
    const draft = await createDraft();
    const publicGet = (key: string) => get(ctx.app, `/api/v1/events/${key}`);
    expect((await publicGet(draft.slug)).statusCode).toBe(404);

    await api.act(draft.id, 'submit');
    expect((await publicGet(draft.slug)).statusCode).toBe(404);
    expect((await api.act(draft.id, 'publish')).statusCode).toBe(409); // cannot skip approval
    await api.review(draft.id, { decision: 'approved' });
    expect((await publicGet(draft.slug)).statusCode).toBe(404); // approved is not yet published
    expect((await get(ctx.app, '/api/v1/events')).json<{ total: number }>().total).toBe(0);

    await api.act(draft.id, 'publish');
    for (const key of [draft.slug, draft.id]) {
      const res = await publicGet(key);
      expect(res.statusCode).toBe(200);
      expect(res.json<{ event: EventItem }>().event.status).toBe('published');
    }
    expect((await get(ctx.app, '/api/v1/events')).json<{ total: number }>().total).toBe(1);
  });

  it('validates completeness on submit', async () => {
    const draft = await createDraft();
    await ctx.handle.db.delete(ticketTiers).where(eq(ticketTiers.eventId, draft.id));
    const res = await api.act(draft.id, 'submit');
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string; details: { problems: string[] } } }>().error).toMatchObject({ code: 'EVENT_INCOMPLETE', details: { problems: ['Add at least one ticket type.'] } });
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, draft.id)))[0]?.status).toBe('draft');
  });

  it('supports changes-requested → resubmit → approve, and rejection, with notes and audit', async () => {
    const draft = await createDraft();
    await api.act(draft.id, 'submit');
    expect((await api.review(draft.id, { decision: 'changes_requested' })).statusCode).toBe(400); // note required
    const changes = await api.review(draft.id, { decision: 'changes_requested', note: 'Add a clearer venue address.' });
    expect(changes.json<{ event: EventItem }>().event).toMatchObject({ status: 'changes_requested', reviewNote: 'Add a clearer venue address.' });
    expect((await api.patch(draft.id, { venue: 'Landmark Centre, Water Corporation Rd' })).statusCode).toBe(200);
    expect((await api.act(draft.id, 'submit')).statusCode).toBe(200);
    expect((await api.review(draft.id, { decision: 'rejected', note: 'Violates content policy.' })).json<{ event: EventItem }>().event.status).toBe('rejected');
    expect((await api.review(draft.id, { decision: 'approved' })).statusCode).toBe(409);
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.entityId, draft.id));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['event.created', 'event.submitted', 'event.changes_requested', 'event.rejected']));
    expect(ctx.queue.named('send-email')).toHaveLength(2);
  });

  it('needs events:approve and forbids reviewing your own event', async () => {
    const draft = await createDraft();
    await api.act(draft.id, 'submit');
    const wrongAdmin = await createAdmin(ctx, ['users:manage']);
    expect((await api.review(draft.id, { decision: 'approved' }, wrongAdmin)).statusCode).toBe(403);
    expect((await api.review(draft.id, { decision: 'approved' }, organizer)).statusCode).toBe(403);
    const selfAdmin = await createUser(ctx, { roles: ['admin', 'organizer'], permissions: ['events:approve'], organizerStatus: 'active' });
    const own = await api.create(eventBody(), selfAdmin);
    const ownId = own.json<{ event: EventItem }>().event.id;
    await api.act(ownId, 'submit', {}, selfAdmin);
    expect((await api.review(ownId, { decision: 'approved' }, selfAdmin)).json<{ error: { code: string } }>().error.code).toBe('CONFLICT_OF_INTEREST');
  });
});

describe('public discovery', () => {
  it('filters by category/city/search, excludes ended events, and paginates', async () => {
    const lagos = await createEvent(ctx, organizer.id, { title: 'Detty Rave', city: 'Lagos', category: 'Music' });
    await createEvent(ctx, organizer.id, { title: 'Abuja Tech Summit', city: 'Abuja', category: 'Tech & Design' });
    await createEvent(ctx, organizer.id, { title: 'Old Show', status: 'published', startInHours: -30, durationHours: 2 });
    await createEvent(ctx, organizer.id, { title: 'Hidden Draft', status: 'draft' });
    const list = async (qs: string) => get(ctx.app, `/api/v1/events${qs}`).then((r) => r.json<{ total: number; items: EventItem[] }>());
    expect((await list('')).total).toBe(2);
    expect((await list('?city=Abuja')).items.map((e) => e.title)).toEqual(['Abuja Tech Summit']);
    expect((await list('?category=Music')).items[0]?.id).toBe(lagos.event.id);
    expect((await list('?q=rave')).total).toBe(1);
    expect((await list('?q=%25')).total).toBe(0); // LIKE wildcards are escaped
    const paged = await list('?pageSize=1&page=2');
    expect(paged).toMatchObject({ total: 2 });
    expect(paged.items).toHaveLength(1);
  });
});

describe('organizer lifecycle: cancel and requests', () => {
  it('cancels an approved event with no sales, but not once tickets are reserved or sold', async () => {
    const empty = await approved(true);
    const ok = await api.act(empty.id, 'cancel', { reason: 'Venue fell through, nothing sold.' });
    expect(ok.json<{ event: EventItem }>().event.status).toBe('cancelled');

    const busy = await approved(true);
    await ctx.handle.db.update(ticketTiers).set({ reservedCount: 2 }).where(eq(ticketTiers.eventId, busy.id));
    const blocked = await api.act(busy.id, 'cancel', { reason: 'Changed my mind about this.' });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('HAS_SALES');
  });

  it('accepts one pending cancellation request and one pending reschedule request per event', async () => {
    const event = await approved(true);
    const cancel = await api.act(event.id, 'cancellation-request', { reason: 'Headliner pulled out of the show.' });
    expect(cancel.statusCode).toBe(201);
    expect((await api.act(event.id, 'cancellation-request', { reason: 'Headliner pulled out of the show.' })).json<{ error: { code: string } }>().error.code).toBe('REQUEST_ALREADY_PENDING');

    const reschedule = { reason: 'Venue is double-booked that weekend.', proposedStartAt: hours(24 * 40), proposedEndAt: hours(24 * 40 + 6) };
    expect((await api.act(event.id, 'reschedule-request', reschedule)).statusCode).toBe(201);
    expect((await api.act(event.id, 'reschedule-request', reschedule)).statusCode).toBe(409);
    expect((await api.act(event.id, 'reschedule-request', { ...reschedule, proposedStartAt: hours(-3) })).statusCode).toBe(400);
    const pending = await get(ctx.app, '/api/v1/admin/change-requests?status=pending', admin.cookie);
    expect(pending.json<{ total: number }>().total).toBe(2);
  });
});

describe('admin suspend / reinstate', () => {
  it('requires step-up; a suspended event stays visible as suspended and can be reinstated', async () => {
    const event = await approved(true);
    const reason = 'Reports of a fraudulent venue listing.';
    expect((await post(ctx.app, `/api/v1/admin/events/${event.id}/suspend`, { reason }, admin.cookie)).statusCode).toBe(400);
    expect((await post(ctx.app, `/api/v1/admin/events/${event.id}/suspend`, { password: 'x'.repeat(10), totpCode: '000000', reason }, admin.cookie)).statusCode).toBe(403);

    const suspended = await post(ctx.app, `/api/v1/admin/events/${event.id}/suspend`, { ...stepUp(ctx, admin), reason }, admin.cookie);
    expect(suspended.json<{ event: EventItem }>().event).toMatchObject({ status: 'suspended', suspensionReason: reason });
    expect((await get(ctx.app, `/api/v1/events/${event.slug}`)).json<{ event: EventItem }>().event.status).toBe('suspended');
    const mail = ctx.queue.named('send-email').at(-1);
    expect(mail?.text).toContain(reason);

    expect((await post(ctx.app, `/api/v1/admin/events/${event.id}/suspend`, { ...stepUp(ctx, admin), reason }, admin.cookie)).statusCode).toBe(409);
    const back = await post(ctx.app, `/api/v1/admin/events/${event.id}/reinstate`, { ...stepUp(ctx, admin), reason: 'Verified with the venue; cleared.' }, admin.cookie);
    expect(back.json<{ event: EventItem }>().event.status).toBe('published');
    expect(back.json<{ event: EventItem }>().event.suspensionReason).toBeUndefined();
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'event.suspended'));
    expect(audit[0]).toMatchObject({ actorId: admin.id, permission: 'events:approve', justification: reason });
  });
});

describe('reschedule approval', () => {
  it('moves the event, opens the refund window, and emails every ticket holder in the event time zone', async () => {
    const event = await approved(true);
    const { feeId } = await seedPolicies(ctx, admin.id);
    const buyer = await createUser(ctx, { email: 'buyer@example.com' });
    await ctx.handle.db.insert(orders).values({
      userId: buyer.id, eventId: event.id, subtotalKobo: 500_000, feeKobo: 25_000, totalKobo: 525_000, feeSnapshotId: feeId, feePercentageBps: 500,
      reservationExpiresAt: new Date(), idempotencyKey: 'k1', status: 'confirmed',
    });
    const proposedStart = hours(24 * 40);
    const reqRes = await api.act(event.id, 'reschedule-request', { reason: 'Venue is double-booked that weekend.', proposedStartAt: proposedStart, proposedEndAt: hours(24 * 40 + 6), proposedVenue: 'Eko Convention Centre' });
    const requestId = reqRes.json<{ request: { id: string } }>().request.id;
    ctx.queue.clear();

    const res = await post(ctx.app, `/api/v1/admin/events/${event.id}/reschedules/${requestId}/review`, { approve: true }, admin.cookie);
    expect(res.json<{ request: { status: string } }>().request.status).toBe('approved');
    const [row] = await ctx.handle.db.select().from(events).where(eq(events.id, event.id));
    expect(row?.startAt.toISOString()).toBe(proposedStart);
    expect(row?.venue).toBe('Eko Convention Centre');
    const deadline = row?.rescheduleRefundDeadline?.getTime() ?? 0;
    expect(deadline).toBeLessThanOrEqual(ctx.clock.now() + 7 * 86_400_000 + 1000);
    expect(deadline).toBeGreaterThan(ctx.clock.now());

    const mails = ctx.queue.named('send-email');
    const holderMail = mails.find((m) => m.to === 'buyer@example.com');
    expect(holderMail?.subject).toContain('rescheduled');
    expect(holderMail?.text).toContain('Eko Convention Centre');
    expect(mails.some((m) => m.to === organizer.email)).toBe(true);
    expect((await post(ctx.app, `/api/v1/admin/events/${event.id}/reschedules/${requestId}/review`, { approve: true }, admin.cookie)).statusCode).toBe(409);
  });

  it('rejecting leaves the schedule alone', async () => {
    const event = await approved(true);
    const reqRes = await api.act(event.id, 'reschedule-request', { reason: 'Venue is double-booked that weekend.', proposedStartAt: hours(24 * 40), proposedEndAt: hours(24 * 40 + 6) });
    const requestId = reqRes.json<{ request: { id: string } }>().request.id;
    const before = (await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.startAt.toISOString();
    const res = await post(ctx.app, `/api/v1/admin/events/${event.id}/reschedules/${requestId}/review`, { approve: false, note: 'Not enough notice.' }, admin.cookie);
    expect(res.json<{ request: { status: string } }>().request.status).toBe('rejected');
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.startAt.toISOString()).toBe(before);
  });
});
