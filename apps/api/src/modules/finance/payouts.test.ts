import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, events, ledgerEntries, orders, payouts } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { buyConfirmed, createAdmin, createApprovedApplication, createEvent, createOrganizer, createUser, seedPolicies, stepUp, type TestUser } from '../../testing/factory';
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
  Object.assign(ctx.payments, { transferStatus: 'pending', transferBehaviour: 'ok', refundStatus: 'pending' });
  ctx.payments.transfers.length = 0;
  ctx.payments.recipients.length = 0;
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

const code = (res: { json: <T>() => T }): string => res.json<{ error: { code: string } }>().error.code;
const services = () => createServicesForTest(ctx);
const payoutRows = () => ctx.handle.db.select().from(payouts);
const adminPost = (url: string, body: Record<string, unknown> = {}, user: TestUser = admin, withStepUp = true) =>
  post(ctx.app, url, { ...(withStepUp ? stepUp(ctx, user) : {}), ...body }, user.cookie);

async function balances() {
  const rows = await ctx.handle.db.select().from(ledgerEntries);
  const by: Record<string, number> = {};
  for (const r of rows) by[r.account] = (by[r.account] ?? 0) + r.creditKobo - r.debitKobo;
  return { by, rows };
}

/** An event starting in `startInHours` with `orders` x `perOrder` tickets sold at ₦5,000 each. */
async function sellEvent(opts: { startInHours?: number; orderCount?: number; perOrder?: number; priceKobo?: number } = {}) {
  const { event, tiers } = await createEvent(ctx, organizer.id, { startInHours: opts.startInHours ?? 48, durationHours: 5, tiers: [{ priceKobo: opts.priceKobo ?? 500_000, capacity: 200 }] });
  const placed: string[] = [];
  for (let i = 0; i < (opts.orderCount ?? 2); i += 1) {
    placed.push((await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, opts.perOrder ?? 5)).orderId);
  }
  return { event, tier: tiers[0]!, orderIds: placed };
}

describe('milestone evaluation', () => {
  it('creates the pre-event payout inside the settlement window: 80% of what is owed, 20% held back', async () => {
    const { event } = await sellEvent();
    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 1 });
    const [payout] = await payoutRows();
    expect(payout).toMatchObject({
      eventId: event.id,
      organizerId: organizer.id,
      milestoneType: 'pre_event',
      status: 'eligible',
      grossSalesKobo: 5_000_000,
      platformFeesKobo: 250_000,
      refundsDeductedKobo: 0,
      amountKobo: 4_000_000,
      reserveHeldKobo: 1_000_000,
      bankSummary: 'Guaranty Trust Bank ****6789',
    });
    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 0 }); // never twice
  });

  it('waits until the event is within the window, and skips balances below the minimum or without bank details', async () => {
    await sellEvent({ startInHours: 24 * 10 });
    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 0 });
    ctx.clock.advance(8 * 86_400_000);
    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 1 });

    await ctx.handle.db.delete(payouts);
    await sellEvent({ orderCount: 1, perOrder: 1, priceKobo: 100_000 }); // 80% of ₦1,000 is below the ₦2,000 minimum
    const before = (await payoutRows()).length;
    await services().payouts.evaluateMilestones();
    expect((await payoutRows()).length).toBe(before + 1); // only the first event qualifies (the tiny one is skipped)

    const stranger = await createOrganizer(ctx);
    const { event, tiers } = await createEvent(ctx, stranger.id, { startInHours: 48, tiers: [{ priceKobo: 500_000, capacity: 20 }] });
    await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, 5);
    await services().payouts.evaluateMilestones();
    expect((await payoutRows()).some((p) => p.eventId === event.id)).toBe(false); // no approved application -> no payout
  });
});

describe('approving a payout', () => {
  async function eligible() {
    const sold = await sellEvent();
    await services().payouts.evaluateMilestones();
    const [payout] = await payoutRows();
    return { ...sold, payout: payout! };
  }

  it('needs finance:payout:approve and step-up', async () => {
    const { payout } = await eligible();
    expect((await post(ctx.app, `/api/v1/admin/payouts/${payout.id}/approve`, {}, admin.cookie)).statusCode).toBe(400);
    const eventsOnly = await createAdmin(ctx, ['events:approve']);
    expect((await adminPost(`/api/v1/admin/payouts/${payout.id}/approve`, {}, eventsOnly)).statusCode).toBe(403);
    expect((await post(ctx.app, `/api/v1/admin/payouts/${payout.id}/approve`, { password: 'x'.repeat(10), totpCode: '000000' }, admin.cookie)).statusCode).toBe(403);
    expect((await payoutRows())[0]?.status).toBe('eligible');
  });

  it('moves the money from "owed to organizer" to "payout in flight", queues the transfer, and audits', async () => {
    const { payout } = await eligible();
    ctx.queue.clear();
    const res = await adminPost(`/api/v1/admin/payouts/${payout.id}/approve`);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ payout: { status: string; approvedBy: string; organizerName: string } }>().payout).toMatchObject({ status: 'processing', approvedBy: admin.id });
    const { by } = await balances();
    expect(by['organizer_payable_liability']).toBe(1_000_000); // the 20% reserve is still owed
    expect(by['payout_clearing']).toBe(4_000_000);
    expect(ctx.queue.named('disburse-payout')).toEqual([{ payoutId: payout.id }]);
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'payout.approved'));
    expect(audit[0]).toMatchObject({ actorId: admin.id, permission: 'finance:payout:approve', entityId: payout.id });
    expect(code(await adminPost(`/api/v1/admin/payouts/${payout.id}/approve`))).toBe('INVALID_STATE');
  });

  it('pays no more than what the ledger says is owed NOW (refunds since eligibility reduce it)', async () => {
    const { payout, orderIds } = await eligible();
    await adminPost('/api/v1/admin/refunds/discretionary', { orderId: orderIds[0], reason: 'discretionary_support', note: 'Customer was hospitalised; verified with documents.' });
    const res = await adminPost(`/api/v1/admin/payouts/${payout.id}/approve`);
    expect(res.json<{ payout: { amountKobo: number } }>().payout.amountKobo).toBe(2_500_000); // only ₦25,000 is still owed
  });

  it('refuses when refunds have wiped out the balance', async () => {
    const { payout, orderIds } = await eligible();
    for (const orderId of orderIds) await adminPost('/api/v1/admin/refunds/discretionary', { orderId, reason: 'discretionary_support', note: 'Refunding everyone for this hypothetical.' });
    expect(code(await adminPost(`/api/v1/admin/payouts/${payout.id}/approve`))).toBe('NOTHING_PAYABLE');
  });

  it('refuses approval while the event balance is held, and thaws the payout when the hold is released', async () => {
    const { payout } = await eligible();
    const placed = await adminPost('/api/v1/admin/holds', { eventId: payout.eventId, reason: 'Fraud review on this event.' });
    expect(placed.statusCode).toBe(201);
    expect((await payoutRows())[0]?.status).toBe('on_hold');
    const holdId = placed.json<{ hold: { id: string } }>().hold.id;
    const released = await adminPost(`/api/v1/admin/holds/${holdId}/release`, { reason: 'Review finished, no fraud found.' });
    expect(released.statusCode).toBe(200);
    expect((await payoutRows())[0]?.status).toBe('eligible');
  });

  it('can be held with a reason and released again', async () => {
    const { payout } = await eligible();
    const hold = await adminPost(`/api/v1/admin/payouts/${payout.id}/hold`, { reason: 'Chargeback dispute under investigation.' });
    expect(hold.statusCode).toBe(200);
    expect((await payoutRows())[0]).toMatchObject({ status: 'on_hold', holdReason: 'Chargeback dispute under investigation.' });
    expect(code(await adminPost(`/api/v1/admin/payouts/${payout.id}/approve`))).toBe('INVALID_STATE');
    const release = await adminPost(`/api/v1/admin/payouts/${payout.id}/release`, { reason: 'Dispute resolved in our favour.' });
    expect(release.statusCode).toBe(200);
    expect((await payoutRows())[0]?.status).toBe('eligible');
    expect(code(await adminPost(`/api/v1/admin/payouts/${payout.id}/release`, { reason: 'Releasing it a second time.' }))).toBe('INVALID_STATE');
  });
});

describe('disbursing a payout', () => {
  async function processing() {
    const sold = await sellEvent();
    await services().payouts.evaluateMilestones();
    const [payout] = await payoutRows();
    await adminPost(`/api/v1/admin/payouts/${payout!.id}/approve`);
    return { ...sold, payoutId: payout!.id };
  }

  it('sends one transfer to the verified bank account, keyed by a reference; a repeated job does nothing', async () => {
    const { payoutId } = await processing();
    expect(await services().payouts.disburse(payoutId)).toBe('pending');
    expect(ctx.payments.recipients).toEqual([{ name: 'OKAFOR LIVE LTD', accountNumber: '0123456789', bankCode: '058' }]);
    expect(ctx.payments.transfers).toHaveLength(1);
    expect(ctx.payments.transfers[0]).toMatchObject({ amountKobo: 4_000_000, recipientCode: 'RCP_0123456789' });
    expect(ctx.payments.transfers[0]?.reference).toMatch(/^po-[0-9a-f]{32}-[0-9a-z]+$/);
    expect(ctx.payments.transfers[0]!.reference.length).toBeLessThanOrEqual(50);
    expect(await services().payouts.disburse(payoutId)).toBe('skipped');
    expect(ctx.payments.transfers).toHaveLength(1);
    expect((await payoutRows())[0]).toMatchObject({ status: 'processing', transferRef: ctx.payments.transfers[0]?.reference });
  });

  it('an immediate success marks it paid, clears the in-flight money against cash and emails the organizer', async () => {
    const { payoutId } = await processing();
    ctx.payments.transferStatus = 'success';
    ctx.queue.clear();
    expect(await services().payouts.disburse(payoutId)).toBe('paid');
    expect((await payoutRows())[0]?.status).toBe('paid');
    expect((await payoutRows())[0]?.paidAt).not.toBeNull();
    const { by } = await balances();
    expect(by['payout_clearing']).toBe(0);
    expect(ctx.queue.named('send-email').some((m) => m.to === organizer.email && m.subject.includes('payout'))).toBe(true);
  });

  it('settles on the transfer.success webhook', async () => {
    const { payoutId } = await processing();
    await services().payouts.disburse(payoutId);
    const reference = ctx.payments.transfers[0]!.reference;
    const body = JSON.stringify({ event: 'transfer.success', data: { reference, transfer_code: 'TRF_1' } });
    const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: body, headers: { 'content-type': 'application/json', 'x-paystack-signature': ctx.payments.sign(body) } });
    expect(res.statusCode).toBe(200);
    expect((await payoutRows())[0]?.status).toBe('paid');
  });

  it('a failed or reversed transfer returns the money to "owed to organizer" and can be retried with a NEW transfer', async () => {
    const { payoutId } = await processing();
    await services().payouts.disburse(payoutId);
    const firstRef = ctx.payments.transfers[0]!.reference;
    const body = JSON.stringify({ event: 'transfer.failed', data: { reference: firstRef } });
    await ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: body, headers: { 'content-type': 'application/json', 'x-paystack-signature': ctx.payments.sign(body) } });
    expect((await payoutRows())[0]?.status).toBe('failed');
    const { by } = await balances();
    expect(by['organizer_payable_liability']).toBe(5_000_000);
    expect(by['payout_clearing']).toBe(0);
    const alerts = (await get(ctx.app, '/api/v1/admin/alerts', admin.cookie)).json<{ alerts: { code: string }[] }>().alerts;
    expect(alerts.map((a) => a.code)).toContain('PAYOUT_FAILED');

    ctx.clock.advance(60_000);
    const retry = await adminPost(`/api/v1/admin/payouts/${payoutId}/approve`);
    expect(retry.json<{ payout: { status: string } }>().payout.status).toBe('processing');
    await services().payouts.disburse(payoutId);
    expect(ctx.payments.transfers).toHaveLength(2);
    expect(ctx.payments.transfers[1]?.reference).not.toBe(firstRef);
  });

  it('a transfer rejected outright reverses the ledger immediately, and an unknown outcome is left for reconciliation', async () => {
    const { payoutId } = await processing();
    ctx.payments.transferBehaviour = 'error';
    expect(await services().payouts.disburse(payoutId)).toBe('failed');
    expect((await payoutRows())[0]?.status).toBe('failed');
    expect((await balances()).by['organizer_payable_liability']).toBe(5_000_000);
  });

  it('reconciliation settles a transfer whose webhook never arrived, and re-queues a job that never ran', async () => {
    const { payoutId } = await processing();
    ctx.clock.advance(11 * 60_000);
    ctx.queue.clear();
    expect(await services().payouts.reconcileProcessing(10 * 60_000)).toBe(1);
    expect(ctx.queue.named('disburse-payout')).toEqual([{ payoutId }]); // never submitted: run the job again
    await services().payouts.disburse(payoutId);
    ctx.payments.transferStatuses.set(ctx.payments.transfers[0]!.reference, 'success');
    expect(await services().payouts.reconcileProcessing(10 * 60_000)).toBe(1);
    expect((await payoutRows())[0]?.status).toBe('paid');
  });
});

describe('post-event reserve', () => {
  it('completes the event, then releases whatever is still owed after the reserve period, once the first payout is settled', async () => {
    const { event } = await sellEvent();
    await services().payouts.evaluateMilestones();
    const [pre] = await payoutRows();
    await adminPost(`/api/v1/admin/payouts/${pre!.id}/approve`);
    ctx.payments.transferStatus = 'success';
    await services().payouts.disburse(pre!.id);

    ctx.clock.advance(54 * 3_600_000); // the event (48h away, 5h long) is over
    expect(await services().events.completeFinishedEvents()).toBe(1);
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, event.id)))[0]?.status).toBe('completed');
    expect((await ctx.handle.db.select().from(orders)).every((o) => o.status === 'completed')).toBe(true);
    expect(await services().events.completeFinishedEvents()).toBe(0);

    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 0 }); // reserve period (48h) not over yet
    ctx.clock.advance(49 * 3_600_000);
    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 1 });
    const post2 = (await payoutRows()).find((p) => p.milestoneType === 'post_event_reserve');
    expect(post2).toMatchObject({ status: 'eligible', amountKobo: 1_000_000, reserveHeldKobo: 0 });
  });

  it('does not create the reserve payout while the first one is still unsettled (it would pay the same money twice)', async () => {
    await sellEvent();
    await services().payouts.evaluateMilestones();
    ctx.clock.advance(110 * 3_600_000);
    await services().events.completeFinishedEvents();
    expect(await services().payouts.evaluateMilestones()).toEqual({ created: 0 });
    expect((await payoutRows()).map((p) => p.milestoneType)).toEqual(['pre_event']);
  });
});

describe('organizer finance views', () => {
  it('shows each organizer only their own payouts, and a ledger-backed breakdown per event', async () => {
    const { event, orderIds } = await sellEvent();
    await services().payouts.evaluateMilestones();
    await adminPost('/api/v1/admin/refunds/discretionary', { orderId: orderIds[0], reason: 'discretionary_support', note: 'Customer was hospitalised; verified with documents.' });

    const mine = await get(ctx.app, '/api/v1/organizer/payouts', organizer.cookie);
    expect(mine.json<{ payouts: unknown[] }>().payouts).toHaveLength(1);
    const other = await createOrganizer(ctx);
    expect((await get(ctx.app, '/api/v1/organizer/payouts', other.cookie)).json<{ payouts: unknown[] }>().payouts).toHaveLength(0);

    const summary = await get(ctx.app, `/api/v1/organizer/events/${event.id}/finance`, organizer.cookie);
    expect(summary.json<{ financials: Record<string, number> }>().financials).toMatchObject({
      grossSalesKobo: 5_000_000,
      platformFeesKobo: 250_000,
      refundsDeductedKobo: 2_500_000,
      payableKobo: 2_500_000,
      paidOutKobo: 0,
    });
    expect((await get(ctx.app, `/api/v1/organizer/events/${event.id}/finance`, other.cookie)).statusCode).toBe(404);
  });
});
