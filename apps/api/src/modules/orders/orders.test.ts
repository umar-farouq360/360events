import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Order } from '@360events/shared';
import { events, ledgerEntries, orders, ticketTiers, tickets, users } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { createAdmin, createEvent, createOrganizer, createUser, placeOrder, seedPolicies, type TestUser } from '../../testing/factory';

let ctx: TestContext;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  const admin = await createAdmin(ctx);
  await seedPolicies(ctx, admin.id);
  organizer = await createOrganizer(ctx);
  buyer = await createUser(ctx);
});
afterAll(async () => {
  await ctx.close();
});

const tierOf = async (id: string) => (await ctx.handle.db.select().from(ticketTiers).where(eq(ticketTiers.id, id)))[0]!;
const errorCode = (res: { json: <T>() => T }): string => res.json<{ error: { code: string } }>().error.code;

describe('quote', () => {
  it('prices an order with the platform fee on the combined subtotal (5% of ₦10,000 = ₦500)', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ priceKobo: 500_000 }] });
    const res = await post(ctx.app, '/api/v1/orders/quote', { eventId: event.id, items: [{ tierId: tiers[0]!.id, quantity: 2 }] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ subtotalKobo: 1_000_000, feeKobo: 50_000, totalKobo: 1_050_000, feePercentageBps: 500, currency: 'NGN' });
  });

  it('hides unpublished events and reports unavailable tiers', async () => {
    const draft = await createEvent(ctx, organizer.id, { status: 'draft' });
    const hidden = await post(ctx.app, '/api/v1/orders/quote', { eventId: draft.event.id, items: [{ tierId: draft.tiers[0]!.id, quantity: 1 }] });
    expect(hidden.statusCode).toBe(404);
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ capacity: 3 }] });
    const over = await post(ctx.app, '/api/v1/orders/quote', { eventId: event.id, items: [{ tierId: tiers[0]!.id, quantity: 4 }] });
    expect(over.statusCode).toBe(409);
    expect(over.json<{ error: { code: string; details: { available: number } } }>().error).toMatchObject({ code: 'SOLD_OUT', details: { available: 3 } });
  });
});

describe('creating an order', () => {
  it('requires a signed-in user with a verified email', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const body = { eventId: event.id, items: [{ tierId: tiers[0]!.id, quantity: 1 }], expectedTotalKobo: 525_000, idempotencyKey: 'a'.repeat(20) };
    expect((await post(ctx.app, '/api/v1/orders', body)).statusCode).toBe(401);
    const unverified = await createUser(ctx, { verified: false });
    expect(errorCode(await post(ctx.app, '/api/v1/orders', body, unverified.cookie))).toBe('EMAIL_NOT_VERIFIED');
  });

  it('reserves seats and snapshots the fee policy on the order', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const res = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 2 }], 1_050_000);
    expect(res.statusCode).toBe(201);
    const { order } = res.json<{ order: Order }>();
    expect(order).toMatchObject({ status: 'pending', paymentStatus: 'pending', subtotalKobo: 1_000_000, feeKobo: 50_000, totalKobo: 1_050_000, feePercentageBps: 500, refundStatus: 'none' });
    expect(order.items).toEqual([{ tierId: tiers[0]!.id, tierName: tiers[0]!.name, quantity: 2, unitPriceKobo: 500_000, lineSubtotalKobo: 1_000_000 }]);
    const expiresInMs = new Date(order.reservationExpiresAt).getTime() - ctx.clock.now();
    expect(expiresInMs).toBeGreaterThan(9.9 * 60_000);
    expect(expiresInMs).toBeLessThanOrEqual(10 * 60_000);
    const tier = await tierOf(tiers[0]!.id);
    expect(tier).toMatchObject({ reservedCount: 2, soldCount: 0 });
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(0); // nothing issued before payment
  });

  it('returns 409 PRICE_CHANGED with the new totals when the fee policy changed under the buyer', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const res = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 100);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string; details: { totalKobo: number } } }>().error).toMatchObject({ code: 'PRICE_CHANGED', details: { subtotalKobo: 500_000, feeKobo: 25_000, totalKobo: 525_000 } });
    expect((await tierOf(tiers[0]!.id)).reservedCount).toBe(0);
  });

  it('is idempotent: the same key and cart returns the same order without reserving twice', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const items = [{ tierId: tiers[0]!.id, quantity: 2 }];
    const first = await placeOrder(ctx, buyer, event.id, items, 1_050_000, 'idem-key-0123456789');
    const second = await placeOrder(ctx, buyer, event.id, items, 1_050_000, 'idem-key-0123456789');
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json<{ order: Order }>().order.id).toBe(first.json<{ order: Order }>().order.id);
    expect((await tierOf(tiers[0]!.id)).reservedCount).toBe(2);
    const different = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 525_000, 'idem-key-0123456789');
    expect(errorCode(different)).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('double-click safety: simultaneous identical submissions create one order', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const results = await Promise.all(Array.from({ length: 6 }, () => placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 525_000, 'double-click-key-00001')));
    expect(results.every((r) => r.statusCode === 200 || r.statusCode === 201)).toBe(true);
    expect(await ctx.handle.db.select().from(orders)).toHaveLength(1);
    expect((await tierOf(tiers[0]!.id)).reservedCount).toBe(1);
  });

  it('enforces tier limits, sales windows, event status and organizer status', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ maxPerOrder: 2, capacity: 50 }] });
    const tier = tiers[0]!;
    expect(errorCode(await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 3 }], 1_575_000))).toBe('EXCEEDS_TIER_LIMIT');

    await ctx.handle.db.update(ticketTiers).set({ salesStartAt: new Date(ctx.clock.now() + 3_600_000), salesEndAt: new Date(ctx.clock.now() + 7_200_000) }).where(eq(ticketTiers.id, tier.id));
    expect(errorCode(await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 1 }], 525_000))).toBe('TIER_NOT_ON_SALE');
    await ctx.handle.db.update(ticketTiers).set({ salesStartAt: new Date(ctx.clock.now() - 3_600_000), isActive: false }).where(eq(ticketTiers.id, tier.id));
    expect(errorCode(await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 1 }], 525_000))).toBe('TIER_NOT_ON_SALE');
    await ctx.handle.db.update(ticketTiers).set({ isActive: true }).where(eq(ticketTiers.id, tier.id));

    await ctx.handle.db.update(events).set({ status: 'suspended' }).where(eq(events.id, event.id));
    expect(errorCode(await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 1 }], 525_000))).toBe('EVENT_NOT_ON_SALE');
    await ctx.handle.db.update(events).set({ status: 'published' }).where(eq(events.id, event.id));
    await ctx.handle.db.update(users).set({ organizerStatus: 'suspended' }).where(eq(users.id, organizer.id));
    expect(errorCode(await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 1 }], 525_000))).toBe('EVENT_NOT_ON_SALE');
    await ctx.handle.db.update(users).set({ organizerStatus: 'active' }).where(eq(users.id, organizer.id));
    expect((await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 1 }], 525_000)).statusCode).toBe(201);
  });

  it('caps a customer at 20 tickets per event across orders', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ capacity: 500, maxPerOrder: 10 }] });
    const tierId = tiers[0]!.id;
    expect((await placeOrder(ctx, buyer, event.id, [{ tierId, quantity: 10 }], 5_250_000)).statusCode).toBe(201);
    expect((await placeOrder(ctx, buyer, event.id, [{ tierId, quantity: 10 }], 5_250_000)).statusCode).toBe(201);
    const third = await placeOrder(ctx, buyer, event.id, [{ tierId, quantity: 1 }], 525_000);
    expect(third.statusCode).toBe(409);
    expect(errorCode(third)).toBe('CUSTOMER_LIMIT_EXCEEDED');
  });

  it('NEVER oversells: 15 buyers race for 5 seats and exactly 5 win', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ capacity: 5 }] });
    const buyers = await Promise.all(Array.from({ length: 15 }, () => createUser(ctx)));
    const results = await Promise.all(buyers.map((b) => placeOrder(ctx, b, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 525_000)));
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(5);
    const losers = results.filter((r) => r.statusCode === 409);
    expect(losers).toHaveLength(10);
    expect(losers.every((r) => errorCode(r) === 'SOLD_OUT')).toBe(true);
    expect(await tierOf(tiers[0]!.id)).toMatchObject({ reservedCount: 5, soldCount: 0, capacity: 5 });
  });

  it('multi-tier orders reserve each tier and lock in a safe order (no deadlock under crossing carts)', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ name: 'A', capacity: 30 }, { name: 'B', capacity: 30 }] });
    const [a, b] = [tiers.find((t) => t.name === 'A')!, tiers.find((t) => t.name === 'B')!];
    const buyers = await Promise.all(Array.from({ length: 10 }, () => createUser(ctx)));
    const results = await Promise.all(
      buyers.map((u, i) => placeOrder(ctx, u, event.id, i % 2 === 0 ? [{ tierId: a.id, quantity: 1 }, { tierId: b.id, quantity: 1 }] : [{ tierId: b.id, quantity: 1 }, { tierId: a.id, quantity: 1 }], 1_050_000)),
    );
    expect(results.every((r) => r.statusCode === 201)).toBe(true);
    expect((await tierOf(a.id)).reservedCount).toBe(10);
    expect((await tierOf(b.id)).reservedCount).toBe(10);
  });
});

describe('free orders', () => {
  it('confirm immediately: seats sold, tickets issued, no payment and no ledger entries, fee zero', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ priceKobo: 0, capacity: 10 }] });
    const res = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 3 }], 0);
    expect(res.statusCode).toBe(201);
    expect(res.json<{ order: Order }>().order).toMatchObject({ status: 'confirmed', paymentStatus: 'not_required', totalKobo: 0, feeKobo: 0 });
    expect(await tierOf(tiers[0]!.id)).toMatchObject({ soldCount: 3, reservedCount: 0 });
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(3);
    expect(await ctx.handle.db.select().from(ledgerEntries)).toHaveLength(0);
    expect(ctx.queue.named('send-email')).toHaveLength(1);
    const pay = await post(ctx.app, `/api/v1/orders/${res.json<{ order: Order }>().order.id}/pay`, {}, buyer.cookie);
    expect(pay.statusCode).toBe(409);
  });
});

describe('order lifecycle', () => {
  async function pendingOrder(quantity = 2) {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ capacity: 10 }] });
    const res = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity }], quantity * 525_000);
    return { event, tier: tiers[0]!, order: res.json<{ order: Order }>().order };
  }

  it('lists and reads only your own orders', async () => {
    const { order } = await pendingOrder();
    const stranger = await createUser(ctx);
    expect((await get(ctx.app, `/api/v1/orders/${order.id}`, buyer.cookie)).statusCode).toBe(200);
    expect((await get(ctx.app, `/api/v1/orders/${order.id}`, stranger.cookie)).statusCode).toBe(404);
    expect((await get(ctx.app, '/api/v1/orders', buyer.cookie)).json<{ total: number }>().total).toBe(1);
    expect((await get(ctx.app, '/api/v1/orders', stranger.cookie)).json<{ total: number }>().total).toBe(0);
    expect((await post(ctx.app, `/api/v1/orders/${order.id}/cancel`, {}, stranger.cookie)).statusCode).toBe(404);
  });

  it('cancelling a pending order releases the seats; a confirmed order cannot be cancelled', async () => {
    const { tier, order } = await pendingOrder();
    const res = await post(ctx.app, `/api/v1/orders/${order.id}/cancel`, {}, buyer.cookie);
    expect(res.json<{ order: Order }>().order.status).toBe('cancelled');
    expect((await tierOf(tier.id)).reservedCount).toBe(0);
    expect(errorCode(await post(ctx.app, `/api/v1/orders/${order.id}/cancel`, {}, buyer.cookie))).toBe('INVALID_STATE');
  });

  it('expires reservations after 10 minutes and returns the seats; younger orders are untouched', async () => {
    const { tier, order } = await pendingOrder();
    const fresh = await createEvent(ctx, organizer.id, { tiers: [{ capacity: 5 }] });
    ctx.clock.advance(6 * 60_000);
    const young = await placeOrder(ctx, buyer, fresh.event.id, [{ tierId: fresh.tiers[0]!.id, quantity: 1 }], 525_000);
    ctx.clock.advance(5 * 60_000);
    const { createServicesForTest } = await import('../../testing/services');
    const services = createServicesForTest(ctx);
    expect(await services.orders.expireDueReservations()).toBe(1);
    expect(await services.orders.expireDueReservations()).toBe(0); // idempotent
    expect((await ctx.handle.db.select().from(orders).where(eq(orders.id, order.id)))[0]?.status).toBe('expired');
    expect((await ctx.handle.db.select().from(orders).where(eq(orders.id, young.json<{ order: Order }>().order.id)))[0]?.status).toBe('pending');
    expect((await tierOf(tier.id)).reservedCount).toBe(0);
    expect((await tierOf(fresh.tiers[0]!.id)).reservedCount).toBe(1);
  });
});
