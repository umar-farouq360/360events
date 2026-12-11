import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Order } from '@360events/shared';
import { auditLogs, feeConfigs, orders, paymentAttempts, settlementConfigs } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { buyConfirmed, createAdmin, createEvent, createOrganizer, createUser, placeOrder, seedPolicies, stepUp, type TestUser } from '../../testing/factory';

let ctx: TestContext;
let admin: TestUser;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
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
const adminPost = (url: string, body: Record<string, unknown>, user: TestUser = admin, withStepUp = true) =>
  post(ctx.app, url, { ...(withStepUp ? stepUp(ctx, user) : {}), ...body }, user.cookie);

describe('fee configuration', () => {
  it('is visible only to config admins, and changes need step-up', async () => {
    expect((await get(ctx.app, '/api/v1/admin/config/fees', buyer.cookie)).statusCode).toBe(403);
    const eventsOnly = await createAdmin(ctx, ['events:approve']);
    expect((await get(ctx.app, '/api/v1/admin/config/fees', eventsOnly.cookie)).statusCode).toBe(403);
    expect((await post(ctx.app, '/api/v1/admin/config/fees', { percentageBasisPoints: 700, fixedKobo: 0 }, admin.cookie)).statusCode).toBe(400);
    const current = await get(ctx.app, '/api/v1/admin/config/fees', admin.cookie);
    expect(current.json<{ current: { percentageBasisPoints: number } }>().current.percentageBasisPoints).toBe(500);
  });

  it('applies a new fee to NEW orders only; existing orders keep their snapshot (§10.4)', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ priceKobo: 1_000_000, capacity: 50 }] });
    const old = await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, 1);
    expect(old.totalKobo).toBe(1_050_000);

    ctx.clock.advance(60_000);
    const res = await adminPost('/api/v1/admin/config/fees', { percentageBasisPoints: 750, fixedKobo: 10_000 });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ config: { percentageBasisPoints: number; updatedBy: string } }>().config).toMatchObject({ percentageBasisPoints: 750, updatedBy: admin.id });

    const fresh = await createUser(ctx);
    const quote = await post(ctx.app, '/api/v1/orders/quote', { eventId: event.id, items: [{ tierId: tiers[0]!.id, quantity: 1 }] });
    expect(quote.json()).toMatchObject({ subtotalKobo: 1_000_000, feeKobo: 85_000, totalKobo: 1_085_000, feePercentageBps: 750 }); // 7.5% + ₦100
    const stale = await placeOrder(ctx, fresh, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 1_050_000); // the customer saw the old price
    expect(code(stale)).toBe('PRICE_CHANGED');

    const [oldOrder] = await ctx.handle.db.select().from(orders).where(eq(orders.id, old.orderId));
    expect(oldOrder).toMatchObject({ feeKobo: 50_000, feePercentageBps: 500, totalKobo: 1_050_000 });

    const history = await get(ctx.app, '/api/v1/admin/config/fees', admin.cookie);
    expect(history.json<{ history: unknown[] }>().history).toHaveLength(2);
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'config.fee_updated'));
    expect(audit[0]).toMatchObject({ actorId: admin.id, permission: 'config:fees:write' });
    expect(audit[0]?.previousState).toMatchObject({ percentageBasisPoints: 500 });
    expect(audit[0]?.newState).toMatchObject({ percentageBasisPoints: 750, fixedKobo: 10_000 });
  });

  it('validates the range and never allows editing or deleting history (append-only)', async () => {
    expect((await adminPost('/api/v1/admin/config/fees', { percentageBasisPoints: 10_001, fixedKobo: 0 })).statusCode).toBe(400);
    expect((await adminPost('/api/v1/admin/config/fees', { percentageBasisPoints: 100, fixedKobo: -1 })).statusCode).toBe(400);
    await expect(ctx.handle.db.update(feeConfigs).set({ percentageBasisPoints: 1 })).rejects.toThrow();
    await expect(ctx.handle.db.delete(settlementConfigs)).rejects.toThrow();
  });

  it('settlement policy is versioned the same way', async () => {
    const res = await adminPost('/api/v1/admin/config/settlement', { daysBeforeEvent: 5, preEventCapPercent: 60, postEventReserveHours: 72, minimumPayoutKobo: 500_000 });
    expect(res.statusCode).toBe(201);
    const view = await get(ctx.app, '/api/v1/admin/config/settlement', admin.cookie);
    expect(view.json<{ current: Record<string, number>; history: unknown[] }>().current).toMatchObject({ daysBeforeEvent: 5, preEventCapPercent: 60, postEventReserveHours: 72 });
    expect(view.json<{ history: unknown[] }>().history).toHaveLength(2);
    expect((await adminPost('/api/v1/admin/config/settlement', { daysBeforeEvent: 5, preEventCapPercent: 101, postEventReserveHours: 72, minimumPayoutKobo: 0 })).statusCode).toBe(400);
  });
});

describe('support cases (DEC-018)', () => {
  it('lets a customer raise a case about their own order, and nobody else\'s', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const { orderId } = await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, 1);
    const res = await post(ctx.app, '/api/v1/support/cases', { subject: 'QR code will not scan', message: 'The ticket QR code fails at the gate.', orderId }, buyer.cookie);
    expect(res.statusCode).toBe(201);
    expect(res.json<{ case: Record<string, unknown> }>().case).toMatchObject({ status: 'open', orderId, eventId: event.id, userEmail: buyer.email });
    const stranger = await createUser(ctx);
    expect((await post(ctx.app, '/api/v1/support/cases', { subject: 'Not my order', message: 'Trying someone else order id here.', orderId }, stranger.cookie)).statusCode).toBe(404);
    expect((await get(ctx.app, '/api/v1/support/cases', stranger.cookie)).json<{ cases: unknown[] }>().cases).toHaveLength(0);
    expect((await get(ctx.app, '/api/v1/support/cases', buyer.cookie)).json<{ cases: unknown[] }>().cases).toHaveLength(1);
    expect((await post(ctx.app, '/api/v1/support/cases', { subject: 'x', message: 'short' }, buyer.cookie)).statusCode).toBe(400);
  });

  it('is triaged by admins with users:manage, audited, and the customer is told when it is resolved', async () => {
    const created = await post(ctx.app, '/api/v1/support/cases', { subject: 'Refund question', message: 'Can I get my money back please?' }, buyer.cookie);
    const caseId = created.json<{ case: { id: string } }>().case.id;
    const support = await createAdmin(ctx, ['users:manage']);
    const list = await get(ctx.app, '/api/v1/admin/support-cases?status=open', support.cookie);
    expect(list.json<{ total: number }>().total).toBe(1);
    expect((await get(ctx.app, '/api/v1/admin/support-cases', organizer.cookie)).statusCode).toBe(403);
    const financeOnly = await createAdmin(ctx, ['finance:refund:process']);
    expect((await get(ctx.app, '/api/v1/admin/support-cases', financeOnly.cookie)).statusCode).toBe(403);

    ctx.queue.clear();
    const patch = await ctx.app.inject({ method: 'PATCH', url: `/api/v1/admin/support-cases/${caseId}`, payload: { status: 'resolved', adminNote: 'Refund approved by finance; arrives in 5 days.' }, headers: { origin: 'http://localhost:3000', cookie: `sid_360events=${support.cookie}` } });
    expect(patch.json<{ case: { status: string; adminNote: string } }>().case).toMatchObject({ status: 'resolved', adminNote: 'Refund approved by finance; arrives in 5 days.' });
    const mail = ctx.queue.named('send-email')[0];
    expect(mail?.to).toBe(buyer.email);
    expect(mail?.text).toContain('Refund approved by finance');
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'support_case.updated'));
    expect(audit[0]).toMatchObject({ actorId: support.id, entityId: caseId });
  });
});

describe('audit log, ledger and alerts views', () => {
  it('lets any admin read the audit trail with filters, and nobody else', async () => {
    const { event } = await createEvent(ctx, organizer.id, { status: 'pending_review' });
    await post(ctx.app, `/api/v1/admin/events/${event.id}/review`, { decision: 'approved' }, admin.cookie);
    const res = await get(ctx.app, `/api/v1/admin/audit-logs?entityType=event&entityId=${event.id}`, admin.cookie);
    const { items, total } = res.json<{ items: { action: string; actorId: string; newState?: string }[]; total: number }>();
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({ action: 'event.approved', actorId: admin.id });
    expect(JSON.parse(items[0]!.newState!)).toEqual({ status: 'approved' });
    const limited = await createAdmin(ctx, ['users:manage']);
    expect((await get(ctx.app, '/api/v1/admin/audit-logs', limited.cookie)).statusCode).toBe(200);
    expect((await get(ctx.app, '/api/v1/admin/audit-logs', organizer.cookie)).statusCode).toBe(403);
    expect((await get(ctx.app, '/api/v1/admin/audit-logs')).statusCode).toBe(401);
  });

  it('exposes the double-entry ledger per event, always balanced', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, 2);
    const res = await get(ctx.app, `/api/v1/admin/ledger?eventId=${event.id}`, admin.cookie);
    const { items } = res.json<{ items: { account: string; debitKobo: number; creditKobo: number; journalGroupId: string }[] }>();
    expect(items).toHaveLength(3);
    expect(items.reduce((s, e) => s + e.debitKobo, 0)).toBe(items.reduce((s, e) => s + e.creditKobo, 0));
    expect(new Set(items.map((e) => e.journalGroupId)).size).toBe(1);
    expect((await get(ctx.app, '/api/v1/admin/ledger', buyer.cookie)).statusCode).toBe(403);
  });

  it('flags payments stuck in pending_verification and long-suspended events', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const order = (await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 525_000)).json<{ order: Order }>().order;
    const reference = (await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie)).json<{ reference: string }>().reference;
    ctx.payments.setTransaction(reference, { amountKobo: 1 });
    await get(ctx.app, `/api/v1/payments/verify?reference=${reference}`, buyer.cookie); // amount mismatch -> pending_verification
    expect((await ctx.handle.db.select().from(paymentAttempts))[0]?.status).toBe('pending_verification');
    expect((await get(ctx.app, '/api/v1/admin/alerts', admin.cookie)).json<{ alerts: unknown[] }>().alerts).toHaveLength(0); // too fresh to alert

    ctx.clock.advance(61 * 60_000);
    const alerts = (await get(ctx.app, '/api/v1/admin/alerts', admin.cookie)).json<{ alerts: { code: string; severity: string }[] }>().alerts;
    expect(alerts).toContainEqual(expect.objectContaining({ code: 'PAYMENT_UNRESOLVED', severity: 'critical' }));

    const suspended = await createEvent(ctx, organizer.id, { status: 'suspended', startInHours: 24 * 30 });
    const { events } = await import('../../db/schema');
    await ctx.handle.db.update(events).set({ suspendedAt: new Date(ctx.clock.now() - 15 * 86_400_000) }).where(eq(events.id, suspended.event.id));
    const later = (await get(ctx.app, '/api/v1/admin/alerts', admin.cookie)).json<{ alerts: { code: string }[] }>().alerts;
    expect(later.map((a) => a.code)).toContain('EVENT_SUSPENDED_LONG');
  });
});
