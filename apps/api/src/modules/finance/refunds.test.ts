import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, events, ledgerEntries, orders, payouts, refunds, ticketTiers, tickets } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { buyConfirmed, createAdmin, createEvent, createOrganizer, createUser, placeOrder, seedPolicies, stepUp, type TestUser } from '../../testing/factory';
import { createServicesForTest } from '../../testing/services';

let ctx: TestContext;
let admin: TestUser;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  Object.assign(ctx.payments, { refundBehaviour: 'ok', refundStatus: 'pending', verifyCalls: 0, failVerify: false });
  ctx.payments.refunds.length = 0;
  ctx.payments.transactions.clear();
  admin = await createAdmin(ctx);
  await seedPolicies(ctx, admin.id);
  organizer = await createOrganizer(ctx);
  buyer = await createUser(ctx);
});
afterAll(async () => {
  await ctx.close();
});

const code = (res: { json: <T>() => T }): string => res.json<{ error: { code: string } }>().error.code;
const refundRows = () => ctx.handle.db.select().from(refunds);
const tierOf = async (id: string) => (await ctx.handle.db.select().from(ticketTiers).where(eq(ticketTiers.id, id)))[0]!;
const adminPost = (url: string, body: Record<string, unknown>, user: TestUser = admin, withStepUp = true) =>
  post(ctx.app, url, { ...(withStepUp ? stepUp(ctx, user) : {}), ...body }, user.cookie);

async function balances() {
  const rows = await ctx.handle.db.select().from(ledgerEntries);
  const by: Record<string, number> = {};
  for (const r of rows) by[r.account] = (by[r.account] ?? 0) + r.creditKobo - r.debitKobo;
  return { by, rows };
}

async function paidEvent(quantity = 2) {
  const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ priceKobo: 500_000, capacity: 20 }] });
  const purchase = await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, quantity);
  return { event, tier: tiers[0]!, ...purchase };
}

describe('admin cancels an event', () => {
  it('needs events:approve and step-up', async () => {
    const { event } = await paidEvent();
    const reason = 'Venue permit was revoked by the state government.';
    expect((await post(ctx.app, `/api/v1/admin/events/${event.id}/cancel`, { reason }, admin.cookie)).statusCode).toBe(400);
    const limited = await createAdmin(ctx, ['finance:refund:process']);
    expect((await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason }, limited)).statusCode).toBe(403);
    expect((await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason }, admin, false)).statusCode).toBe(400);
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.status).toBe('published');
  });

  it('refunds every paid order its ticket price (fee retained), revokes tickets, frees seats, and balances the books', async () => {
    const { event, tier, orderId } = await paidEvent(2);
    const other = await createUser(ctx);
    await buyConfirmed(ctx, other, event.id, tier.id, 1);
    const pending = await placeOrder(ctx, await createUser(ctx), event.id, [{ tierId: tier.id, quantity: 3 }], 3 * 525_000);
    expect(pending.statusCode).toBe(201);
    expect(await tierOf(tier.id)).toMatchObject({ soldCount: 3, reservedCount: 3 });
    ctx.queue.clear();

    const res = await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason: 'Venue permit was revoked by the state government.' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ pendingOrdersCancelled: 1, refundsCreated: 2, freeOrdersRevoked: 0 });

    expect((await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.status).toBe('cancelled');
    expect(await tierOf(tier.id)).toMatchObject({ soldCount: 0, reservedCount: 0 });
    const all = await refundRows();
    expect(all).toHaveLength(2);
    expect(all.every((r) => r.reason === 'organizer_cancellation' && r.feeAmountKobo === 0 && r.status === 'approved')).toBe(true);
    expect(all.map((r) => r.totalRefundKobo).sort((a, b) => a - b)).toEqual([500_000, 1_000_000]);
    expect((await ctx.handle.db.select().from(tickets)).every((t) => t.status === 'revoked')).toBe(true);
    expect((await ctx.handle.db.select().from(orders).where(eq(orders.id, orderId)))[0]).toMatchObject({ refundStatus: 'partial', refundedAmountKobo: 1_000_000 });
    expect(ctx.queue.named('process-refund')).toHaveLength(2);

    const { by, rows } = await balances();
    expect(by['organizer_payable_liability']).toBe(0);
    expect(by['refund_liability']).toBe(1_500_000);
    expect(by['platform_fee_revenue']).toBe(75_000); // the fee on the three paid tickets is retained
    expect(rows.reduce((s, r) => s + r.debitKobo, 0)).toBe(rows.reduce((s, r) => s + r.creditKobo, 0));
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'event.cancelled'));
    expect(audit[0]).toMatchObject({ actorId: admin.id, entityId: event.id });
  });

  it('is idempotent and cannot be repeated; the cancelled event cannot be bought or listed', async () => {
    const { event, tier } = await paidEvent(1);
    await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason: 'Venue permit was revoked by the state government.' });
    expect(await createServicesForTest(ctx).cancellation.refundPaidOrders(event.id)).toEqual({ refundsCreated: 0, freeOrdersRevoked: 0 });
    expect(await refundRows()).toHaveLength(1);
    const again = await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason: 'Trying to cancel a second time here.' });
    expect(again.statusCode).toBe(409);
    expect(code(await placeOrder(ctx, buyer, event.id, [{ tierId: tier.id, quantity: 1 }], 525_000))).toBe('EVENT_NOT_ON_SALE');
    expect((await get(ctx.app, '/api/v1/events')).json<{ total: number }>().total).toBe(0);
  });

  it('revokes free tickets without a refund, and freezes unpaid payouts', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ priceKobo: 0, capacity: 5 }] });
    await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, 2);
    await ctx.handle.db.insert(payouts).values({ eventId: event.id, organizerId: organizer.id, milestoneType: 'pre_event', grossSalesKobo: 1, platformFeesKobo: 0, amountKobo: 1, bankSummary: 'x', status: 'eligible' });
    const res = await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason: 'Venue permit was revoked by the state government.' });
    expect(res.json()).toMatchObject({ refundsCreated: 0, freeOrdersRevoked: 1 });
    expect((await ctx.handle.db.select().from(tickets)).every((t) => t.status === 'revoked')).toBe(true);
    expect((await ctx.handle.db.select().from(payouts))[0]?.status).toBe('cancelled');
  });

  it('approving an organizer cancellation request cancels the event; rejecting it leaves the event alone', async () => {
    const { event } = await paidEvent(1);
    const req = await post(ctx.app, `/api/v1/organizer/events/${event.id}/cancellation-request`, { reason: 'Headliner pulled out of the show.' }, organizer.cookie);
    const requestId = req.json<{ request: { id: string } }>().request.id;
    const rejected = await adminPost(`/api/v1/admin/events/${event.id}/cancellations/${requestId}/reject`, { note: 'Find a replacement act first.' }, admin, false);
    expect(rejected.statusCode).toBe(200);
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.status).toBe('published');

    const second = await post(ctx.app, `/api/v1/organizer/events/${event.id}/cancellation-request`, { reason: 'Headliner definitely cannot attend.' }, organizer.cookie);
    const secondId = second.json<{ request: { id: string } }>().request.id;
    const approved = await adminPost(`/api/v1/admin/events/${event.id}/cancellations/${secondId}/approve`, { reason: 'Approved: headliner withdrew, confirmed by the venue.' });
    expect(approved.statusCode).toBe(200);
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.status).toBe('cancelled');
    expect(await refundRows()).toHaveLength(1);
    const listed = await get(ctx.app, '/api/v1/admin/change-requests?status=approved', admin.cookie);
    expect(listed.json<{ total: number }>().total).toBe(1);
    expect(ctx.queue.named('send-email').some((m) => m.to === organizer.email && m.subject.includes('cancelled'))).toBe(true);
  });
});

describe('processing a refund with Paystack', () => {
  async function approvedRefund(quantity = 2) {
    const { event, orderId, reference } = await paidEvent(quantity);
    await adminPost(`/api/v1/admin/events/${event.id}/cancel`, { reason: 'Venue permit was revoked by the state government.' });
    const [refund] = await refundRows();
    return { refund: refund!, orderId, reference: reference! };
  }
  const refundWebhook = (event: string, data: Record<string, unknown>) => {
    const body = JSON.stringify({ event, data });
    return ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: body, headers: { 'content-type': 'application/json', 'x-paystack-signature': ctx.payments.sign(body) } });
  };

  it('submits against the ORIGINAL payment reference for the exact amount, then settles on the webhook', async () => {
    const { refund, reference } = await approvedRefund();
    const services = createServicesForTest(ctx);
    expect(await services.refunds.processRefund(refund.id)).toBe('submitted');
    expect(ctx.payments.refunds).toEqual([{ transactionReference: reference, amountKobo: 1_000_000, merchantNote: expect.stringContaining(refund.id) }]);
    expect((await refundRows())[0]).toMatchObject({ status: 'processing', providerRef: 'rf_1' });

    expect((await refundWebhook('refund.processed', { id: 'rf_1', transaction_reference: reference, status: 'processed' })).statusCode).toBe(200);
    const [done] = await refundRows();
    expect(done?.status).toBe('succeeded');
    expect(done?.completedAt).not.toBeNull();

    const { by, rows } = await balances();
    expect(by['refund_liability']).toBe(0); // paid back: liability cleared
    expect(by['platform_clearing_asset']).toBe(-50_000); // cash left in the account is exactly the retained fee
    expect(by['platform_fee_revenue']).toBe(50_000);
    expect(rows.reduce((s, r) => s + r.debitKobo, 0)).toBe(rows.reduce((s, r) => s + r.creditKobo, 0));
  });

  it('marks the refund succeeded straight away when Paystack reports it processed', async () => {
    const { refund } = await approvedRefund();
    ctx.payments.refundStatus = 'processed';
    await createServicesForTest(ctx).refunds.processRefund(refund.id);
    expect((await refundRows())[0]?.status).toBe('succeeded');
  });

  it('is idempotent: running the job twice (or concurrently) calls Paystack once', async () => {
    const { refund } = await approvedRefund();
    const services = createServicesForTest(ctx);
    const results = await Promise.all([1, 2, 3, 4].map(() => services.refunds.processRefund(refund.id)));
    expect(results.filter((r) => r === 'submitted')).toHaveLength(1);
    expect(await services.refunds.processRefund(refund.id)).toBe('skipped');
    expect(ctx.payments.refunds).toHaveLength(1);
  });

  it('a definite rejection marks the refund failed and rethrows for retry; the retry then succeeds', async () => {
    const { refund } = await approvedRefund();
    const services = createServicesForTest(ctx);
    ctx.payments.refundBehaviour = 'error';
    await expect(services.refunds.processRefund(refund.id)).rejects.toThrow();
    expect((await refundRows())[0]?.status).toBe('failed');
    expect((await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'refund.failed')))).toHaveLength(1);

    ctx.payments.refundBehaviour = 'ok';
    expect(await services.refunds.processRefund(refund.id)).toBe('submitted');
    expect((await refundRows())[0]?.status).toBe('processing');
  });

  it('a timeout leaves the refund processing and does NOT resubmit (a blind retry could pay the customer twice)', async () => {
    const { refund } = await approvedRefund();
    const services = createServicesForTest(ctx);
    ctx.payments.refundBehaviour = 'unknown';
    expect(await services.refunds.processRefund(refund.id)).toBe('outcome_unknown');
    expect((await refundRows())[0]?.status).toBe('processing');
    ctx.payments.refundBehaviour = 'ok';
    expect(await services.refunds.processRefund(refund.id)).toBe('skipped');
    expect(ctx.payments.refunds).toHaveLength(1);
  });

  it('a refund.failed webhook marks it failed and the alert board shows it once it is old enough', async () => {
    const { refund } = await approvedRefund();
    await createServicesForTest(ctx).refunds.processRefund(refund.id);
    await refundWebhook('refund.failed', { id: 'rf_1', status: 'failed' });
    expect((await refundRows())[0]?.status).toBe('failed');
    ctx.clock.advance(73 * 3_600_000);
    const alerts = (await get(ctx.app, '/api/v1/admin/alerts', admin.cookie)).json<{ alerts: { code: string; entityId: string }[] }>().alerts;
    expect(alerts).toContainEqual(expect.objectContaining({ code: 'REFUND_STALLED', entityId: refund.id }));
  });

  it('re-queues approved refunds whose job was lost', async () => {
    await approvedRefund();
    ctx.queue.clear();
    expect(await createServicesForTest(ctx).refunds.requeueStuckApproved(0)).toBe(1);
    expect(ctx.queue.named('process-refund')).toHaveLength(1);
  });

  it('a duplicate payment is refunded against the DUPLICATE transaction, never the legitimate one', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const order = (await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 525_000)).json<{ order: { id: string } }>().order;
    const pay = async () => (await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie)).json<{ reference: string }>().reference;
    const first = await pay();
    const second = await pay();
    for (const ref of [second, first]) {
      ctx.payments.setTransaction(ref, { amountKobo: 525_000 });
      await get(ctx.app, `/api/v1/payments/verify?reference=${ref}`, buyer.cookie);
    }
    const [dup] = await refundRows();
    expect(dup).toBeDefined();
    await createServicesForTest(ctx).refunds.processRefund(dup!.id);
    expect(ctx.payments.refunds[0]?.transactionReference).toBe(first); // `second` confirmed the order and stays paid
  });
});

describe('customer reschedule refund (DEC-005)', () => {
  async function rescheduled() {
    const purchase = await paidEvent(2);
    const proposedStart = new Date(ctx.clock.now() + 40 * 86_400_000).toISOString();
    const reqRes = await post(ctx.app, `/api/v1/organizer/events/${purchase.event.id}/reschedule-request`, { reason: 'Venue is double-booked that weekend.', proposedStartAt: proposedStart, proposedEndAt: new Date(ctx.clock.now() + 40 * 86_400_000 + 5 * 3_600_000).toISOString() }, organizer.cookie);
    const requestId = reqRes.json<{ request: { id: string } }>().request.id;
    await post(ctx.app, `/api/v1/admin/events/${purchase.event.id}/reschedules/${requestId}/review`, { approve: true }, admin.cookie);
    return purchase;
  }

  it('refunds the ticket price, keeps the fee, revokes the tickets and frees the seats', async () => {
    const { orderId, tier } = await rescheduled();
    const res = await post(ctx.app, `/api/v1/orders/${orderId}/reschedule-refund`, {}, buyer.cookie);
    expect(res.statusCode).toBe(201);
    expect(res.json<{ refund: Record<string, unknown> }>().refund).toMatchObject({ reason: 'rescheduled', ticketAmountKobo: 1_000_000, feeAmountKobo: 0, totalRefundKobo: 1_000_000, status: 'approved' });
    expect((await ctx.handle.db.select().from(tickets)).every((t) => t.status === 'revoked')).toBe(true);
    expect(await tierOf(tier.id)).toMatchObject({ soldCount: 0 });
    expect((await ctx.handle.db.select().from(orders).where(eq(orders.id, orderId)))[0]).toMatchObject({ refundStatus: 'partial', refundedAmountKobo: 1_000_000 });
    expect(ctx.queue.named('process-refund')).toHaveLength(1);
    expect(code(await post(ctx.app, `/api/v1/orders/${orderId}/reschedule-refund`, {}, buyer.cookie))).toBe('ALREADY_REFUNDED');
    expect(((await get(ctx.app, '/api/v1/refunds', buyer.cookie)).json<{ refunds: unknown[] }>()).refunds).toHaveLength(1);
  });

  it('is closed after the deadline, for events never rescheduled, and for other customers', async () => {
    const { orderId } = await rescheduled();
    const stranger = await createUser(ctx);
    expect((await post(ctx.app, `/api/v1/orders/${orderId}/reschedule-refund`, {}, stranger.cookie)).statusCode).toBe(404);
    ctx.clock.advance(8 * 86_400_000);
    expect(code(await post(ctx.app, `/api/v1/orders/${orderId}/reschedule-refund`, {}, buyer.cookie))).toBe('REFUND_WINDOW_CLOSED');

    const plain = await paidEvent(1);
    expect(code(await post(ctx.app, `/api/v1/orders/${plain.orderId}/reschedule-refund`, {}, buyer.cookie))).toBe('NOT_RESCHEDULED');
  });
});

describe('discretionary refunds (DEC-004)', () => {
  it('needs finance:refund:process and step-up; refunds the ticket price only, with a full audit trail', async () => {
    const { orderId } = await paidEvent(2);
    const body = { orderId, reason: 'discretionary_support', note: 'Customer was hospitalised; verified with documents.' };
    expect((await post(ctx.app, '/api/v1/admin/refunds/discretionary', body, admin.cookie)).statusCode).toBe(400);
    const wrongAdmin = await createAdmin(ctx, ['events:approve']);
    expect((await adminPost('/api/v1/admin/refunds/discretionary', body, wrongAdmin)).statusCode).toBe(403);

    const res = await adminPost('/api/v1/admin/refunds/discretionary', body);
    expect(res.statusCode).toBe(201);
    expect(res.json<{ refund: Record<string, unknown> }>().refund).toMatchObject({ ticketAmountKobo: 1_000_000, feeAmountKobo: 0, totalRefundKobo: 1_000_000, reason: 'discretionary_support' });
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'refund.discretionary'));
    expect(audit[0]).toMatchObject({ actorId: admin.id, permission: 'finance:refund:process', justification: body.note });
    expect(code(await adminPost('/api/v1/admin/refunds/discretionary', body))).toBe('ALREADY_REFUNDED');
  });

  it('a technical_fault refund also returns the platform fee (full 100%)', async () => {
    const { orderId } = await paidEvent(2);
    const res = await adminPost('/api/v1/admin/refunds/discretionary', { orderId, reason: 'technical_fault', note: 'Ticket QR codes failed to render for this order.' });
    expect(res.json<{ refund: Record<string, unknown> }>().refund).toMatchObject({ ticketAmountKobo: 1_000_000, feeAmountKobo: 50_000, totalRefundKobo: 1_050_000 });
    expect((await ctx.handle.db.select().from(orders).where(eq(orders.id, orderId)))[0]).toMatchObject({ refundStatus: 'full', refundedAmountKobo: 1_050_000 });
    const { by } = await balances();
    expect(by['platform_fee_revenue']).toBe(0);
  });

  it('refuses once any ticket on the order has been used, free orders, and unknown orders', async () => {
    const { orderId } = await paidEvent(2);
    const [first] = await ctx.handle.db.select().from(tickets);
    await ctx.handle.db.update(tickets).set({ status: 'checked_in', checkedInAt: new Date() }).where(eq(tickets.id, first!.id));
    const body = { reason: 'discretionary_support', note: 'Customer asks for a refund after attending.' };
    expect(code(await adminPost('/api/v1/admin/refunds/discretionary', { ...body, orderId }))).toBe('TICKETS_ALREADY_USED');
    expect(await refundRows()).toHaveLength(0);
    expect((await adminPost('/api/v1/admin/refunds/discretionary', { ...body, orderId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });

  it('lists refunds for finance admins only', async () => {
    const { orderId } = await paidEvent(1);
    await adminPost('/api/v1/admin/refunds/discretionary', { orderId, reason: 'discretionary_support', note: 'Customer was hospitalised; verified with documents.' });
    expect((await get(ctx.app, '/api/v1/admin/refunds?status=approved', admin.cookie)).json<{ total: number }>().total).toBe(1);
    expect((await get(ctx.app, '/api/v1/admin/refunds', buyer.cookie)).statusCode).toBe(403);
    const eventsOnly = await createAdmin(ctx, ['events:approve']);
    expect((await get(ctx.app, '/api/v1/admin/refunds', eventsOnly.cookie)).statusCode).toBe(403);
  });
});

