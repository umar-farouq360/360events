/**
 * Races that move money or seats, run against real PostgreSQL. Each test fires the competing actions
 * together, accepts any ordering the business rules allow, and then checks that the books and the
 * inventory still agree.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Order } from '@360events/shared';
import { ledgerEntries, orderItems, orders, payouts, refunds, ticketTiers, tickets } from '../db/schema';
import { createTestContext, get, post, TEST_ORIGIN, type TestContext } from '../testing/app';
import { truncateAll } from '../testing/db';
import {
  buyConfirmed,
  createAdmin,
  createApprovedApplication,
  createEvent,
  createOrganizer,
  createUser,
  placeOrder,
  seedPolicies,
  type TestUser,
} from '../testing/factory';
import { createServicesForTest } from '../testing/services';
import type { AuthUser } from './auth/types';
import type { TicketView } from './tickets/tickets.service';

const PRICE = 500_000;
const WITH_FEE = 525_000; // 5% platform fee
const REQUEST = { ip: '127.0.0.1', userAgent: null };

let ctx: TestContext;
let admin: TestUser;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  Object.assign(ctx.payments, { transferStatus: 'pending', transferBehaviour: 'ok', refundStatus: 'pending' });
  ctx.payments.transfers.length = 0;
  ctx.payments.transferStatuses.clear();
  ctx.payments.transactions.clear();
  admin = await createAdmin(ctx);
  await seedPolicies(ctx, admin.id);
  organizer = await createOrganizer(ctx);
  await createApprovedApplication(ctx, organizer.id);
  buyer = await createUser(ctx);
});
afterAll(async () => {
  await ctx.close();
});

const services = () => createServicesForTest(ctx);
const code = (res: { json: <T>() => T }): string => res.json<{ error: { code: string } }>().error.code;
const actor = (user: TestUser): AuthUser => ({
  id: user.id,
  name: user.name,
  email: user.email,
  roles: ['admin'],
  adminPermissions: [],
  emailVerified: true,
  totpEnabled: true,
  organizerStatus: 'none',
  sessionId: 'test',
});

/** Invariants that must hold after any sequence of actions, in any order. */
async function expectBooksBalanced(): Promise<void> {
  const db = ctx.handle.db;
  const [entries, payoutRows, refundRows, tiers, ticketRows, orderRows, items] = await Promise.all([
    db.select().from(ledgerEntries),
    db.select().from(payouts),
    db.select().from(refunds),
    db.select().from(ticketTiers),
    db.select().from(tickets),
    db.select().from(orders),
    db.select().from(orderItems),
  ]);

  const journals = new Map<string, number>();
  const accounts = new Map<string, number>(); // credits minus debits
  for (const e of entries) {
    journals.set(e.journalGroupId, (journals.get(e.journalGroupId) ?? 0) + e.debitKobo - e.creditKobo);
    accounts.set(e.account, (accounts.get(e.account) ?? 0) + e.creditKobo - e.debitKobo);
  }
  expect([...journals.values()].filter((net) => net !== 0)).toEqual([]);

  const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);
  expect(accounts.get('payout_clearing') ?? 0).toBe(
    sum(payoutRows.filter((p) => p.status === 'processing').map((p) => p.amountKobo)),
  );
  expect(accounts.get('refund_liability') ?? 0).toBe(
    sum(refundRows.filter((r) => r.status !== 'succeeded').map((r) => r.totalRefundKobo)),
  );

  const pending = new Set(orderRows.filter((o) => o.status === 'pending').map((o) => o.id));
  for (const tier of tiers) {
    const sold = ticketRows.filter((t) => t.tierId === tier.id && (t.status === 'issued' || t.status === 'checked_in'));
    const held = items.filter((i) => i.tierId === tier.id && pending.has(i.orderId));
    expect(tier.soldCount).toBe(sold.length);
    expect(tier.reservedCount).toBe(sum(held.map((i) => i.quantity)));
    expect(tier.soldCount + tier.reservedCount).toBeLessThanOrEqual(tier.capacity);
  }
}

async function setupEvent(capacity = 100) {
  const { event, tiers } = await createEvent(ctx, organizer.id, {
    startInHours: 48,
    tiers: [{ priceKobo: PRICE, capacity }],
  });
  return { event, tierId: tiers[0]!.id };
}

/** A pending order with a payment started and Paystack reporting it paid, but nothing confirmed yet. */
async function paidButUnconfirmed() {
  const { event, tierId } = await setupEvent();
  const order = (await placeOrder(ctx, buyer, event.id, [{ tierId, quantity: 2 }], 2 * WITH_FEE)).json<{ order: Order }>().order;
  const { reference } = (await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie)).json<{ reference: string }>();
  ctx.payments.setTransaction(reference, { amountKobo: order.totalKobo });
  return { order, reference };
}

/** Two confirmed orders of 5 tickets each, with the 80% pre-event payout waiting for approval. */
async function eligiblePayout() {
  const { event, tierId } = await setupEvent();
  const first = await buyConfirmed(ctx, buyer, event.id, tierId, 5);
  await buyConfirmed(ctx, buyer, event.id, tierId, 5);
  await services().payouts.evaluateMilestones();
  const [payout] = await ctx.handle.db.select().from(payouts).where(eq(payouts.eventId, event.id));
  return { event, orderId: first.orderId, payout: payout! };
}

const payoutRow = async (id: string) => (await ctx.handle.db.select().from(payouts).where(eq(payouts.id, id)))[0]!;

describe('buying', () => {
  it('two buyers racing for the last ticket: one gets it, nothing is oversold', async () => {
    const { event, tierId } = await setupEvent(1);
    const other = await createUser(ctx);
    const results = await Promise.all(
      [buyer, other].map((user) => placeOrder(ctx, user, event.id, [{ tierId, quantity: 1 }], WITH_FEE)),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(code(results.find((r) => r.statusCode === 409)!)).toBe('SOLD_OUT');
    await expectBooksBalanced();
  });

  it('the same order sent twice at once with one idempotency key is created once', async () => {
    const { event, tierId } = await setupEvent();
    const send = () => placeOrder(ctx, buyer, event.id, [{ tierId, quantity: 2 }], 2 * WITH_FEE, 'same-key-0123456789');
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect(new Set(results.map((r) => r.json<{ order: Order }>().order.id)).size).toBe(1);
    await expectBooksBalanced();
  });

  it('a duplicate Paystack webhook delivered at the same time issues tickets and money entries once', async () => {
    const { reference } = await paidButUnconfirmed();
    const body = JSON.stringify({ event: 'charge.success', data: { id: 42, reference, status: 'success' } });
    const deliver = () =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/paystack',
        payload: body,
        headers: { 'content-type': 'application/json', 'x-paystack-signature': ctx.payments.sign(body) },
      });
    const results = await Promise.all([deliver(), deliver()]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(2);
    expect(await ctx.handle.db.select().from(refunds)).toHaveLength(0);
    expect(await ctx.handle.db.select().from(ledgerEntries)).toHaveLength(3);
    await expectBooksBalanced();
  });

  it('a payment arriving while the reservation is being expired still ends in one confirmed order', async () => {
    const { order, reference } = await paidButUnconfirmed();
    ctx.clock.advance(20 * 60_000);
    await Promise.all([services().payments.applyPayment(reference), services().orders.expireDueReservations()]);
    const [row] = await ctx.handle.db.select().from(orders).where(eq(orders.id, order.id));
    expect(row?.status).toBe('confirmed');
    await expectBooksBalanced();
  });
});

describe('gate', () => {
  async function gate() {
    const { event, tierId } = await setupEvent();
    const { orderId } = await buyConfirmed(ctx, buyer, event.id, tierId, 1);
    const [view] = (await get(ctx.app, '/api/v1/tickets', buyer.cookie)).json<{ tickets: TicketView[] }>().tickets;
    const { pin } = (
      await post(ctx.app, `/api/v1/organizer/events/${event.id}/scanner-pins`, { label: 'Gate', hoursValid: 24 }, organizer.cookie)
    ).json<{ pin: string }>();
    const { token } = (await post(ctx.app, '/api/v1/scanner/auth', { eventId: event.id, pin })).json<{ token: string }>();
    const scan = () =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/scanner/check-in',
        payload: { code: view!.qrPayload },
        headers: { origin: TEST_ORIGIN, authorization: `Bearer ${token}` },
      });
    return { orderId, scan };
  }

  it('a double check-in admits the ticket once', async () => {
    const { scan } = await gate();
    const results = await Promise.all([scan(), scan()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    await expectBooksBalanced();
  });

  it('a check-in racing a refund of the same ticket lets exactly one of them happen', async () => {
    const { orderId, scan } = await gate();
    const [entry, refund] = await Promise.allSettled([
      scan(),
      services().refunds.discretionaryRefund(actor(admin), { orderId, reason: 'technical_fault', note: 'Customer dispute' }, REQUEST),
    ]);
    const admitted = entry.status === 'fulfilled' && entry.value.statusCode === 200;
    expect(admitted).toBe(refund.status === 'rejected');
    await expectBooksBalanced();
  });
});

describe('payouts and refunds', () => {
  it('a refund racing a payout approval leaves the ledger consistent either way', async () => {
    const { event, orderId, payout } = await eligiblePayout();
    await Promise.all([
      services().payouts.approve(actor(admin), payout.id, REQUEST),
      services().refunds.discretionaryRefund(actor(admin), { orderId, reason: 'rescheduled', note: 'Customer dispute' }, REQUEST),
    ]);
    const { amountKobo } = await payoutRow(payout.id);
    // Approval first pays the full 80%; refund first caps it at what is still owed.
    expect([4_000_000, 2_500_000]).toContain(amountKobo);
    const { financials } = await services().payouts.eventFinance(actor(organizer), event.id);
    expect(financials.payableKobo).toBe(5_000_000 - 2_500_000 - amountKobo);
    await expectBooksBalanced();
  });

  it('a double refund of one order refunds it once', async () => {
    const { orderId } = await eligiblePayout();
    const refund = () =>
      services().refunds.discretionaryRefund(actor(admin), { orderId, reason: 'rescheduled', note: 'Double click' }, REQUEST);
    const results = await Promise.allSettled([refund(), refund()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expectBooksBalanced();
  });

  it('two approvals of one payout queue one transfer', async () => {
    const { payout } = await eligiblePayout();
    const approve = () => services().payouts.approve(actor(admin), payout.id, REQUEST);
    const results = await Promise.allSettled([approve(), approve()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(ctx.queue.named('disburse-payout')).toHaveLength(1);
    await expectBooksBalanced();
  });

  it('a hold placed while a payout is processing stops the transfer and returns the money', async () => {
    const { event, payout } = await eligiblePayout();
    await services().payouts.approve(actor(admin), payout.id, REQUEST);
    await services().payouts.placeHold(actor(admin), { eventId: event.id }, 'Suspected fraud', REQUEST);
    expect(await services().payouts.disburse(payout.id)).toBe('failed');
    expect(ctx.payments.transfers).toHaveLength(0);
    await expectBooksBalanced();
  });

  it('a hold racing an approval never lets money leave', async () => {
    const { event, payout } = await eligiblePayout();
    await Promise.allSettled([
      services().payouts.approve(actor(admin), payout.id, REQUEST),
      services().payouts.placeHold(actor(admin), { eventId: event.id }, 'Suspected fraud', REQUEST),
    ]);
    await services().payouts.disburse(payout.id);
    expect(ctx.payments.transfers).toHaveLength(0);
    expect(['failed', 'on_hold']).toContain((await payoutRow(payout.id)).status);
    await expectBooksBalanced();
  });

  it('a hold does not reverse a transfer that was sent before the job crashed', async () => {
    const { event, payout } = await eligiblePayout();
    await services().payouts.approve(actor(admin), payout.id, REQUEST);
    await services().payouts.disburse(payout.id);
    // Crash after Paystack accepted the transfer but before its reference was saved.
    await ctx.handle.db.update(payouts).set({ transferRef: null }).where(eq(payouts.id, payout.id));
    await services().payouts.placeHold(actor(admin), { eventId: event.id }, 'Suspected fraud', REQUEST);

    expect(await services().payouts.disburse(payout.id)).toBe('pending');
    expect((await payoutRow(payout.id)).status).toBe('processing');
    expect(ctx.payments.transfers).toHaveLength(1);
    await expectBooksBalanced();
  });
});
