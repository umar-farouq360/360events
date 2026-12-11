import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { events, orders, payouts, refunds } from '../db/schema';
import { getTestDatabaseUrl } from '../db/env';
import { createTestContext, post, type TestContext } from '../testing/app';
import { truncateAll } from '../testing/db';
import { buyConfirmed, createAdmin, createApprovedApplication, createEvent, createOrganizer, createUser, placeOrder, seedPolicies, stepUp, type TestUser } from '../testing/factory';
import { createServicesForTest, depsForTest } from '../testing/services';
import { Notifier } from '../modules/notifications/notifier';
import { createServices } from '../services';
import { createBoss } from './boss';
import { createJobHandlers } from './handlers';
import { ALL_QUEUES, ensureQueues, InMemoryQueue, PgBossQueue, QUEUES } from './queue';
import { SCHEDULES, startWorkers } from './runtime';

let ctx: TestContext;
let admin: TestUser;
let organizer: TestUser;
let buyer: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.email.sent.length = 0;
  ctx.email.failNext = false;
  ctx.clock.value = Date.now();
  Object.assign(ctx.payments, { refundStatus: 'pending', refundBehaviour: 'ok', transferStatus: 'pending' });
  ctx.payments.refunds.length = 0;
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

const handlers = () => createJobHandlers(createServicesForTest(ctx), depsForTest(ctx));

describe('queue plumbing', () => {
  it('every queue has a retry policy, a handler, and the scheduled ones have a cron', () => {
    expect(ALL_QUEUES.sort()).toEqual(['disburse-payout', 'expire-reservation', 'paystack-reconcile', 'process-refund', 'send-email', 'sla-monitor']);
    expect(Object.keys(handlers()).sort()).toEqual([...ALL_QUEUES].sort());
    expect(Object.keys(SCHEDULES).sort()).toEqual(['expire-reservation', 'paystack-reconcile', 'sla-monitor']);
  });

  it('the in-memory queue de-duplicates by singleton key (like pg-boss does)', async () => {
    const queue = new InMemoryQueue();
    await queue.enqueue('process-refund', { refundId: 'a' }, { singletonKey: 'k' });
    await queue.enqueue('process-refund', { refundId: 'a' }, { singletonKey: 'k' });
    await queue.enqueue('process-refund', { refundId: 'b' }, { singletonKey: 'k2' });
    expect(queue.named('process-refund')).toHaveLength(2);
  });
});

describe('job handlers', () => {
  it('send-email delivers through the provider and throws on outage so the job is retried', async () => {
    const h = handlers();
    await h['send-email']({ to: 'a@b.com', subject: 'Hello', text: 'Body' });
    expect(ctx.email.sent).toHaveLength(1);
    ctx.email.failNext = true;
    await expect(h['send-email']({ to: 'a@b.com', subject: 'Again', text: 'Body' })).rejects.toThrow('simulated email outage');
  });

  it('expire-reservation releases due holds', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const placed = await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 2 }], 1_050_000);
    expect(placed.statusCode).toBe(201);
    ctx.clock.advance(11 * 60_000);
    expect(await handlers()['expire-reservation']({})).toBe(1);
    expect((await ctx.handle.db.select().from(orders))[0]?.status).toBe('expired');
  });

  it('process-refund and disburse-payout handlers are idempotent no-ops for unknown ids', async () => {
    const h = handlers();
    expect(await h['process-refund']({ refundId: '00000000-0000-4000-8000-000000000000' })).toBe('skipped');
    expect(await h['disburse-payout']({ payoutId: '00000000-0000-4000-8000-000000000000' })).toBe('skipped');
  });

  it('sla-monitor completes finished events, opens payouts, recovers missing cancellation refunds and mails finance admins once per window', async () => {
    const done = await createEvent(ctx, organizer.id, { startInHours: 48, durationHours: 5, tiers: [{ priceKobo: 500_000, capacity: 50 }] });
    await buyConfirmed(ctx, buyer, done.event.id, done.tiers[0]!.id, 5);
    const doomed = await createEvent(ctx, organizer.id, { startInHours: 24 * 20, tiers: [{ priceKobo: 500_000, capacity: 50 }] });
    await buyConfirmed(ctx, buyer, doomed.event.id, doomed.tiers[0]!.id, 2);
    // A cancellation whose refund phase never ran (crash): the event is cancelled but orders are unrefunded.
    await ctx.handle.db.update(events).set({ status: 'cancelled' }).where(eq(events.id, doomed.event.id));

    const first = (await handlers()['sla-monitor']({})) as Record<string, number>;
    expect(first).toMatchObject({ refundsCreated: 1, payoutsCreated: 1 });
    expect((await ctx.handle.db.select().from(refunds)).length).toBe(1);
    expect((await ctx.handle.db.select().from(payouts)).length).toBe(1);
    expect(first['alerts']).toBeGreaterThanOrEqual(0);

    ctx.clock.advance(54 * 3_600_000);
    const second = (await handlers()['sla-monitor']({})) as Record<string, number>;
    expect(second['completed']).toBe(1);
    expect((await ctx.handle.db.select().from(events).where(eq(events.id, done.event.id)))[0]?.status).toBe('completed');

    // A stalled refund makes the board non-empty; finance admins get ONE digest per 6-hour window.
    ctx.clock.advance(80 * 3_600_000);
    ctx.queue.clear();
    await handlers()['sla-monitor']({});
    await handlers()['sla-monitor']({});
    const digests = ctx.queue.named('send-email').filter((m) => m.to === admin.email);
    expect(digests).toHaveLength(1);
    expect(digests[0]?.subject).toMatch(/need attention/);
    expect(digests[0]?.text).toContain('REFUND_STALLED');
  });

  it('paystack-reconcile settles unheard payments', async () => {
    const { event, tiers } = await createEvent(ctx, organizer.id);
    const order = (await placeOrder(ctx, buyer, event.id, [{ tierId: tiers[0]!.id, quantity: 1 }], 525_000)).json<{ order: { id: string } }>().order;
    const ref = (await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, buyer.cookie)).json<{ reference: string }>().reference;
    ctx.payments.setTransaction(ref, { amountKobo: 525_000 });
    ctx.clock.advance(20 * 60_000);
    const result = (await handlers()['paystack-reconcile']({})) as { payments: { confirmed: number } };
    expect(result.payments.confirmed).toBe(1);
    expect((await ctx.handle.db.select().from(orders).where(eq(orders.id, order.id)))[0]?.status).toBe('confirmed');
  });
});

describe('pg-boss integration (real queue in PostgreSQL)', () => {
  it('delivers email and refund jobs end to end through a worker, and installs the cron schedules', async () => {
    // 1. A real refund waiting to be processed.
    const { event, tiers } = await createEvent(ctx, organizer.id, { tiers: [{ priceKobo: 500_000, capacity: 20 }] });
    await buyConfirmed(ctx, buyer, event.id, tiers[0]!.id, 1);
    await post(ctx.app, `/api/v1/admin/events/${event.id}/cancel`, { ...stepUp(ctx, admin), reason: 'Venue permit was revoked by the state government.' }, admin.cookie);
    const [refund] = await ctx.handle.db.select().from(refunds);
    expect(refund?.status).toBe('approved');

    // 2. A worker process: real pg-boss, our handlers, the same database.
    const boss = await createBoss(getTestDatabaseUrl(), { supervise: false, schedule: true });
    try {
      await ensureQueues(boss);
      const workerDeps = { ...depsForTest(ctx), queue: new PgBossQueue(boss), notifier: new Notifier(new PgBossQueue(boss)) };
      await startWorkers(boss, createJobHandlers(createServices(workerDeps), workerDeps), workerDeps.logger);

      const queue = new PgBossQueue(boss);
      await queue.enqueue(QUEUES.sendEmail, { to: 'pgboss@example.com', subject: 'Through the real queue', text: 'hello' });
      await queue.enqueue(QUEUES.processRefund, { refundId: refund!.id }, { singletonKey: `refund:${refund!.id}` });

      const deadline = Date.now() + 20_000;
      let status = 'approved';
      while (Date.now() < deadline) {
        status = (await ctx.handle.db.select().from(refunds).where(eq(refunds.id, refund!.id)))[0]!.status;
        if (status === 'processing' && ctx.email.sent.some((m) => m.to === 'pgboss@example.com')) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(ctx.email.sent.some((m) => m.subject === 'Through the real queue')).toBe(true);
      expect(status).toBe('processing'); // submitted to the (fake) Paystack by the worker
      expect(ctx.payments.refunds).toHaveLength(1);

      const schedules = (await boss.getSchedules()).map((s) => s.name).sort();
      expect(schedules).toEqual(expect.arrayContaining(['expire-reservation', 'paystack-reconcile', 'sla-monitor']));
    } finally {
      await boss.stop({ graceful: false });
    }
  }, 40_000);
});
