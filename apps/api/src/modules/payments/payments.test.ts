import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Order } from '@360events/shared';
import { auditLogs, ledgerEntries, orders, paymentAttempts, refunds, ticketTiers, tickets, webhookEvents } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { createAdmin, createEvent, createOrganizer, createUser, placeOrder, seedPolicies, type TestUser } from '../../testing/factory';
import { createServicesForTest } from '../../testing/services';

let ctx: TestContext;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  ctx.payments.failVerify = false;
  ctx.payments.verifyCalls = 0;
  ctx.payments.initializeBehaviour = 'ok';
  ctx.payments.initialized.length = 0;
  ctx.payments.transactions.clear();
  const admin = await createAdmin(ctx);
  await seedPolicies(ctx, admin.id);
  organizer = await createOrganizer(ctx);
  buyer = await createUser(ctx);
});
afterAll(async () => {
  await ctx.close();
});

const tierOf = async (id: string) => (await ctx.handle.db.select().from(ticketTiers).where(eq(ticketTiers.id, id)))[0]!;
const orderRow = async (id: string) => (await ctx.handle.db.select().from(orders).where(eq(orders.id, id)))[0]!;
const code = (res: { json: <T>() => T }): string => res.json<{ error: { code: string } }>().error.code;

async function setup(opts: { capacity?: number; quantity?: number } = {}) {
  const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ capacity: opts.capacity ?? 10, priceKobo: 500_000 }] });
  const quantity = opts.quantity ?? 2;
  const res = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity }], quantity * 525_000);
  const order = res.json<{ order: Order }>().order;
  return { event, tier: tiers[0]!, order, total: order.totalKobo };
}

async function startPayment(order: Order, user: TestUser = buyer): Promise<string> {
  const res = await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, user.cookie);
  expect(res.statusCode).toBe(200);
  return res.json<{ reference: string }>().reference;
}

const verify = (reference: string, user: TestUser = buyer) => get(ctx.app, `/api/v1/payments/verify?reference=${reference}`, user.cookie);

function webhook(payload: unknown, signature?: string) {
  const body = JSON.stringify(payload);
  return ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: body, headers: { 'content-type': 'application/json', 'x-paystack-signature': signature ?? ctx.payments.sign(body) } });
}

async function balances() {
  const rows = await ctx.handle.db.select().from(ledgerEntries);
  const byAccount: Record<string, number> = {};
  for (const r of rows) byAccount[r.account] = (byAccount[r.account] ?? 0) + r.creditKobo - r.debitKobo;
  return { rows, byAccount };
}

describe('starting a payment', () => {
  it('creates a sandbox attempt for the exact order total, extends the hold, and returns the checkout URL', async () => {
    const { order, total } = await setup();
    const res = await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie);
    const { authorizationUrl, reference } = res.json<{ authorizationUrl: string; reference: string }>();
    expect(authorizationUrl).toBe(`https://checkout.paystack.test/${reference}`);
    expect(reference).toMatch(/^360e-[0-9a-f]{24}$/);
    expect(ctx.payments.initialized[0]).toMatchObject({ amountKobo: total, email: buyer.email, reference });
    const [attempt] = await ctx.handle.db.select().from(paymentAttempts);
    expect(attempt).toMatchObject({ status: 'processing', amountKobo: total, provider: 'paystack_sandbox' });
    const row = await orderRow(order.id);
    expect(row.paymentGraceUntil).not.toBeNull();
    expect(row.paymentGraceUntil!.getTime()).toBeGreaterThanOrEqual(ctx.clock.now() + 5 * 60_000 - 1000);
  });

  it('abandons the previous attempt when the customer retries, and keeps only owner access', async () => {
    const { order } = await setup();
    const first = await startPayment(order);
    const second = await startPayment(order);
    expect(second).not.toBe(first);
    const attempts = await ctx.handle.db.select().from(paymentAttempts);
    expect(attempts.find((a) => a.reference === first)?.status).toBe('abandoned');
    expect(attempts.find((a) => a.reference === second)?.status).toBe('processing');
    const stranger = await createUser(ctx);
    expect((await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, stranger.cookie)).statusCode).toBe(404);
    expect((await verify(first, stranger)).statusCode).toBe(404);
  });

  it('refuses expired, cancelled or already-paid orders', async () => {
    const { order } = await setup();
    ctx.clock.advance(11 * 60_000);
    expect(code(await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie))).toBe('RESERVATION_EXPIRED');
    const other = await setup();
    await post(ctx.app, `/api/v1/orders/${other.order.id}/cancel`, {}, buyer.cookie);
    expect(code(await post(ctx.app, `/api/v1/orders/${other.order.id}/pay`, {}, buyer.cookie))).toBe('INVALID_STATE');
  });

  it('marks the attempt failed on a definite provider error, and pending_verification on a timeout', async () => {
    const { order } = await setup();
    ctx.payments.initializeBehaviour = 'error';
    const failed = await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie);
    expect(failed.statusCode).toBe(502);
    expect(code(failed)).toBe('PAYMENT_PROVIDER_ERROR');
    ctx.payments.initializeBehaviour = 'unknown';
    const timeout = await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie);
    expect(timeout.statusCode).toBe(504);
    const statuses = (await ctx.handle.db.select().from(paymentAttempts)).map((a) => a.status).sort();
    expect(statuses).toEqual(['failed', 'pending_verification']);
    expect((await orderRow(order.id)).status).toBe('pending');
  });

  it('extends the hold so a slow checkout is not expired mid-payment', async () => {
    const { order, tier } = await setup();
    ctx.clock.advance(9 * 60_000);
    await startPayment(order);
    ctx.clock.advance(3 * 60_000); // 12 min: past the 10-minute hold but inside the grace
    const services = createServicesForTest(ctx);
    expect(await services.orders.expireDueReservations()).toBe(0);
    expect((await tierOf(tier.id)).reservedCount).toBe(2);
    ctx.clock.advance(4 * 60_000); // 16 min: grace over
    expect(await services.orders.expireDueReservations()).toBe(1);
    expect((await tierOf(tier.id)).reservedCount).toBe(0);
  });
});

describe('confirming a payment (verify callback)', () => {
  it('confirms exactly once: seats sold, tickets issued, ledger balanced, email queued', async () => {
    const { order, tier, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    ctx.queue.clear();

    const res = await verify(reference);
    expect(res.json<{ outcome: string; order: Order }>()).toMatchObject({ outcome: 'confirmed', order: { status: 'confirmed', paymentStatus: 'successful' } });
    expect(await tierOf(tier.id)).toMatchObject({ soldCount: 2, reservedCount: 0 });
    const issued = await ctx.handle.db.select().from(tickets);
    expect(issued).toHaveLength(2);
    expect(issued.every((t) => t.status === 'issued' && t.userId === buyer.id)).toBe(true);
    expect(new Set(issued.map((t) => t.credentialCode)).size).toBe(2);

    const { byAccount, rows } = await balances();
    expect(byAccount).toMatchObject({ organizer_payable_liability: 1_000_000, platform_fee_revenue: 50_000, platform_clearing_asset: -1_050_000 });
    expect(rows.reduce((s, r) => s + r.debitKobo, 0)).toBe(rows.reduce((s, r) => s + r.creditKobo, 0));
    expect(ctx.queue.named('send-email')[0]?.subject).toContain('Your tickets');

    const again = await verify(reference);
    expect(again.json<{ outcome: string }>().outcome).toBe('already_processed');
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(2);
    expect(await ctx.handle.db.select().from(ledgerEntries)).toHaveLength(3);
  });

  it('five simultaneous confirmations still issue tickets once', async () => {
    const { order, total } = await setup({ quantity: 3 });
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    const results = await Promise.all(Array.from({ length: 5 }, () => verify(reference)));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(3);
    expect(await ctx.handle.db.select().from(ledgerEntries)).toHaveLength(3);
    expect((await orderRow(order.id)).status).toBe('confirmed');
  });

  it('does not confirm when Paystack has not reported success', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('not_successful');
    ctx.payments.setTransaction(reference, { amountKobo: total, status: 'failed' });
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('not_successful');
    expect((await orderRow(order.id)).status).toBe('pending');
    expect((await ctx.handle.db.select().from(paymentAttempts))[0]?.status).toBe('failed');
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(0);
  });

  it('never trusts the amount: an underpayment is held for review, not confirmed', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total - 1 });
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('amount_mismatch');
    expect((await orderRow(order.id)).status).toBe('pending');
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(0);
    expect((await ctx.handle.db.select().from(paymentAttempts))[0]?.status).toBe('pending_verification');
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'payment.amount_mismatch'));
    expect(audit).toHaveLength(1);
  });

  it('rejects a currency mismatch the same way', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total, currency: 'USD' });
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('amount_mismatch');
  });
});

describe('Paystack webhook', () => {
  const chargeSuccess = (reference: string) => ({ event: 'charge.success', data: { id: 987654, reference, status: 'success' } });

  it('rejects a missing or wrong signature and records nothing', async () => {
    const { order } = await setup();
    const reference = await startPayment(order);
    const bad = await webhook(chargeSuccess(reference), 'deadbeef');
    expect(bad.statusCode).toBe(401);
    expect(code(bad)).toBe('INVALID_SIGNATURE');
    const none = await ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: '{}', headers: { 'content-type': 'application/json' } });
    expect(none.statusCode).toBe(401);
    expect(await ctx.handle.db.select().from(webhookEvents)).toHaveLength(0);
  });

  it('is exempt from the Origin check but verifies against the exact raw body', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    const body = JSON.stringify(chargeSuccess(reference));
    const tampered = await ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: `${body} `, headers: { 'content-type': 'application/json', 'x-paystack-signature': ctx.payments.sign(body) } });
    expect(tampered.statusCode).toBe(401);
    const ok = await webhook(chargeSuccess(reference));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ received: true });
    expect((await orderRow(order.id)).status).toBe('confirmed');
  });

  it('confirms on charge.success, and a re-delivery is a harmless duplicate', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    expect((await webhook(chargeSuccess(reference))).statusCode).toBe(200);
    expect((await webhook(chargeSuccess(reference))).statusCode).toBe(200);
    const stored = await ctx.handle.db.select().from(webhookEvents);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ status: 'processed', eventType: 'charge.success', provider: 'paystack_sandbox' });
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(2);
    expect(ctx.payments.verifyCalls).toBe(1); // the duplicate never reached Paystack
  });

  it('answers 500 (so Paystack retries) when processing fails, then succeeds on redelivery', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    ctx.payments.failVerify = true;
    const failed = await webhook(chargeSuccess(reference));
    expect(failed.statusCode).toBeGreaterThanOrEqual(500);
    expect((await ctx.handle.db.select().from(webhookEvents))[0]?.status).toBe('failed');
    expect((await orderRow(order.id)).status).toBe('pending');

    ctx.payments.failVerify = false;
    expect((await webhook(chargeSuccess(reference))).statusCode).toBe(200);
    expect((await ctx.handle.db.select().from(webhookEvents))[0]?.status).toBe('processed');
    expect((await orderRow(order.id)).status).toBe('confirmed');
  });

  it('ignores event types it does not handle, and unknown references', async () => {
    expect((await webhook({ event: 'customeridentification.success', data: { id: 1 } })).statusCode).toBe(200);
    expect((await webhook(chargeSuccess('360e-unknown'))).statusCode).toBe(200);
    const statuses = (await ctx.handle.db.select().from(webhookEvents)).map((w) => w.status).sort();
    expect(statuses).toEqual(['ignored', 'processed']);
  });

  it('rejects a signed but malformed payload', async () => {
    const body = JSON.stringify({ nope: true });
    const res = await webhook({ nope: true }, ctx.payments.sign(body));
    expect(res.statusCode).toBe(400);
  });
});

describe('late and duplicate payments (§8.3)', () => {
  it('payment after expiry with seats still free: reclaims them and issues tickets', async () => {
    const { order, tier, total } = await setup({ capacity: 10 });
    const reference = await startPayment(order);
    ctx.clock.advance(20 * 60_000);
    await createServicesForTest(ctx).orders.expireDueReservations();
    expect((await orderRow(order.id)).status).toBe('expired');
    expect((await tierOf(tier.id)).reservedCount).toBe(0);

    ctx.payments.setTransaction(reference, { amountKobo: total });
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('confirmed');
    expect((await orderRow(order.id)).status).toBe('confirmed');
    expect(await tierOf(tier.id)).toMatchObject({ soldCount: 2, reservedCount: 0 });
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(2);
  });

  it('payment after expiry when the event sold out meanwhile: automatic 100% refund, no tickets', async () => {
    const { order, tier, total } = await setup({ capacity: 2, quantity: 2 });
    const reference = await startPayment(order);
    ctx.clock.advance(20 * 60_000);
    await createServicesForTest(ctx).orders.expireDueReservations();
    const rival = await createUser(ctx);
    expect((await placeOrder(ctx, rival, order.eventId, [{ tierId: tier.id, quantity: 2 }], 1_050_000)).statusCode).toBe(201);

    ctx.payments.setTransaction(reference, { amountKobo: total });
    ctx.queue.clear();
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('unfulfillable_refunded');

    expect((await orderRow(order.id))).toMatchObject({ status: 'unfulfillable_late_payment', refundStatus: 'full', refundedAmountKobo: total });
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(0);
    const [refund] = await ctx.handle.db.select().from(refunds);
    expect(refund).toMatchObject({ status: 'approved', reason: 'technical_fault', ticketAmountKobo: 1_000_000, feeAmountKobo: 50_000, totalRefundKobo: total });
    expect(ctx.queue.named('process-refund')).toEqual([{ refundId: refund!.id }]);
    const { byAccount } = await balances();
    expect(byAccount).toMatchObject({ refund_liability: total, platform_clearing_asset: -total });
    expect(byAccount['organizer_payable_liability']).toBeUndefined(); // the organizer is never credited for a sale that did not happen
    expect((await tierOf(tier.id)).soldCount).toBe(0);
  });

  it('payment after the customer cancelled the order is refunded in full', async () => {
    const { order, tier, total } = await setup();
    const reference = await startPayment(order);
    await post(ctx.app, `/api/v1/orders/${order.id}/cancel`, {}, buyer.cookie);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    expect((await verify(reference)).json<{ outcome: string }>().outcome).toBe('unfulfillable_refunded');
    expect((await orderRow(order.id)).status).toBe('unfulfillable_late_payment');
    expect((await ctx.handle.db.select().from(refunds))[0]?.totalRefundKobo).toBe(total);
    expect((await tierOf(tier.id)).reservedCount).toBe(0);
  });

  it('a second successful payment for an already-paid order is refunded without touching the order', async () => {
    const { order, total } = await setup();
    const first = await startPayment(order);
    const second = await startPayment(order); // first is now "abandoned"
    ctx.payments.setTransaction(second, { amountKobo: total });
    expect((await verify(second)).json<{ outcome: string }>().outcome).toBe('confirmed');
    ctx.payments.setTransaction(first, { amountKobo: total }); // the customer also completed the old tab
    expect((await verify(first)).json<{ outcome: string }>().outcome).toBe('duplicate_refunded');

    expect(await orderRow(order.id)).toMatchObject({ status: 'confirmed', refundedAmountKobo: 0, refundStatus: 'none' });
    expect(await ctx.handle.db.select().from(tickets)).toHaveLength(2);
    const [refund] = await ctx.handle.db.select().from(refunds);
    expect(refund).toMatchObject({ totalRefundKobo: total, reason: 'technical_fault' });
    const { byAccount, rows } = await balances();
    expect(byAccount['refund_liability']).toBe(total);
    expect(byAccount['organizer_payable_liability']).toBe(1_000_000); // credited once, not twice
    expect(rows.reduce((s, r) => s + r.debitKobo, 0)).toBe(rows.reduce((s, r) => s + r.creditKobo, 0));
  });
});

describe('reconciliation of unheard payments', () => {
  it('settles an attempt whose webhook never arrived', async () => {
    const { order, total } = await setup();
    const reference = await startPayment(order);
    ctx.payments.setTransaction(reference, { amountKobo: total });
    ctx.clock.advance(30 * 60_000);
    const services = createServicesForTest(ctx);
    expect(await services.payments.reconcileStaleAttempts(15 * 60_000)).toEqual({ checked: 1, confirmed: 1 });
    expect((await orderRow(order.id)).status).toBe('confirmed');
    expect(await services.payments.reconcileStaleAttempts(15 * 60_000)).toEqual({ checked: 0, confirmed: 0 });
  });
});
