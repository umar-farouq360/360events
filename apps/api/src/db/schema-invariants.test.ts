import { randomUUID } from 'node:crypto';
import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN_PERMISSIONS,
  EVENT_STATUSES,
  LEDGER_ACCOUNTS,
  ORDER_STATUSES,
  REFUND_STATUSES,
  USER_ROLES,
} from '@360events/shared';
import { createDb, type DbHandle } from './client';
import { getTestDatabaseUrl } from './env';
import { runSeed } from './seed';
import * as schema from './schema';

let handle: DbHandle;

beforeAll(() => {
  handle = createDb(getTestDatabaseUrl());
});

afterAll(async () => {
  await handle.pool.end();
});

function isPgTable(value: unknown): value is PgTable {
  return is(value, PgTable);
}

const allTableNames = Object.values(schema as Record<string, unknown>)
  .filter(isPgTable)
  .map((table) => getTableName(table));

beforeEach(async () => {
  // TRUNCATE is not blocked by the append-only triggers, so it can reset the append-only tables.
  const list = allTableNames.map((name) => `"${name}"`).join(', ');
  await handle.db.execute(sql.raw(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`));
});

/** Drizzle wraps driver errors; the PostgreSQL error (code, constraint) is on `cause`. */
interface PgErrorShape {
  code?: string;
  constraint?: string;
  message?: string;
}

function pgError(error: unknown): PgErrorShape {
  if (typeof error === 'object' && error !== null) {
    const outer = error as { cause?: unknown } & PgErrorShape;
    if (typeof outer.cause === 'object' && outer.cause !== null) return outer.cause as PgErrorShape;
    return outer;
  }
  return {};
}

async function expectPgFailure(
  promise: Promise<unknown>,
  expected: { code: string; constraint?: string; message?: RegExp },
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error: unknown) {
    caught = error;
  }
  expect(caught, 'expected the statement to be rejected by PostgreSQL').toBeDefined();
  const info = pgError(caught);
  expect(info.code).toBe(expected.code);
  if (expected.constraint !== undefined) expect(info.constraint).toBe(expected.constraint);
  if (expected.message !== undefined) expect(info.message).toMatch(expected.message);
}

const UNIQUE = '23505';
const CHECK = '23514';
const RESTRICT = '23001';

// ---------- fixtures ----------

async function makeUser(email = `u-${randomUUID()}@example.com`) {
  const [user] = await handle.db.insert(schema.users).values({ name: 'Test User', email, passwordHash: 'x' }).returning();
  if (user === undefined) throw new Error('user insert failed');
  return user;
}

async function makeEvent(organizerId: string, slug = `event-${randomUUID()}`) {
  const [event] = await handle.db
    .insert(schema.events)
    .values({
      organizerId,
      title: 'Test Event',
      slug,
      category: 'Music',
      city: 'Lagos',
      venue: 'Somewhere',
      startAt: new Date('2030-01-01T18:00:00Z'),
      endAt: new Date('2030-01-01T23:00:00Z'),
    })
    .returning();
  if (event === undefined) throw new Error('event insert failed');
  return event;
}

function tierValues(eventId: string, overrides: Partial<typeof schema.ticketTiers.$inferInsert> = {}) {
  return {
    eventId,
    name: `Tier ${randomUUID()}`,
    priceKobo: 500_000,
    capacity: 10,
    salesStartAt: new Date('2029-01-01T00:00:00Z'),
    salesEndAt: new Date('2029-12-31T00:00:00Z'),
    ...overrides,
  };
}

async function makeTier(eventId: string, overrides: Partial<typeof schema.ticketTiers.$inferInsert> = {}) {
  const [tier] = await handle.db.insert(schema.ticketTiers).values(tierValues(eventId, overrides)).returning();
  if (tier === undefined) throw new Error('tier insert failed');
  return tier;
}

async function makeFeeConfig(adminId: string) {
  const [fee] = await handle.db
    .insert(schema.feeConfigs)
    .values({ percentageBasisPoints: 500, fixedKobo: 0, updatedBy: adminId })
    .returning();
  if (fee === undefined) throw new Error('fee insert failed');
  return fee;
}

async function makeOrder(userId: string, eventId: string, feeId: string, overrides: Partial<typeof schema.orders.$inferInsert> = {}) {
  const [order] = await handle.db
    .insert(schema.orders)
    .values({
      userId,
      eventId,
      subtotalKobo: 1_000_000,
      feeKobo: 50_000,
      totalKobo: 1_050_000,
      feeSnapshotId: feeId,
      feePercentageBps: 500,
      reservationExpiresAt: new Date('2030-01-01T00:00:00Z'),
      idempotencyKey: `idem-${randomUUID()}`,
      ...overrides,
    })
    .returning();
  if (order === undefined) throw new Error('order insert failed');
  return order;
}

async function orderFixture() {
  const admin = await makeUser();
  const customer = await makeUser();
  const event = await makeEvent(admin.id);
  const fee = await makeFeeConfig(admin.id);
  const order = await makeOrder(customer.id, event.id, fee.id);
  return { admin, customer, event, fee, order };
}

// ---------- tests ----------
describe('enums match @360events/shared', () => {
  async function labels(typeName: string): Promise<string[]> {
    const result = await handle.pool.query<{ enumlabel: string }>(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = $1 ORDER BY e.enumsortorder`,
      [typeName],
    );
    return result.rows.map((row) => row.enumlabel);
  }

  it.each([
    ['user_role', USER_ROLES],
    ['admin_permission', ADMIN_PERMISSIONS],
    ['event_status', EVENT_STATUSES],
    ['order_status', ORDER_STATUSES],
    ['refund_status', REFUND_STATUSES],
    ['ledger_account', LEDGER_ACCOUNTS],
  ] as const)('%s has exactly the shared tuple values, in order', async (typeName, tuple) => {
    expect(await labels(typeName)).toEqual([...tuple]);
  });
});

describe('identity', () => {
  it('rejects a duplicate email', async () => {
    await makeUser('dup@example.com');
    await expectPgFailure(makeUser('dup@example.com'), { code: UNIQUE, constraint: 'users_email_key' });
  });

  it('rejects an email that is not trimmed and lower-cased', async () => {
    await expectPgFailure(makeUser('Mixed@Example.com'), { code: CHECK, constraint: 'users_email_normalized_chk' });
  });

  it('applies safe defaults: customer role, no admin permissions, organizer status none', async () => {
    const user = await makeUser();
    expect(user.roles).toEqual(['customer']);
    expect(user.adminPermissions).toEqual([]);
    expect(user.organizerStatus).toBe('none');
  });

  it('rejects a duplicate session token hash', async () => {
    const user = await makeUser();
    const values = { userId: user.id, tokenHash: 'same-hash', expiresAt: new Date('2030-01-01') };
    await handle.db.insert(schema.sessions).values(values);
    await expectPgFailure(handle.db.insert(schema.sessions).values(values), { code: UNIQUE, constraint: 'sessions_token_hash_key' });
  });
});

describe('events and ticket tiers', () => {
  it('rejects a duplicate event slug', async () => {
    const organizer = await makeUser();
    await makeEvent(organizer.id, 'same-slug');
    await expectPgFailure(makeEvent(organizer.id, 'same-slug'), { code: UNIQUE, constraint: 'events_slug_key' });
  });

  it('rejects an event that ends before it starts', async () => {
    const organizer = await makeUser();
    await expectPgFailure(
      handle.db.insert(schema.events).values({
        organizerId: organizer.id,
        title: 'Bad',
        slug: 'bad-times',
        category: 'Music',
        city: 'Lagos',
        venue: 'Nowhere',
        startAt: new Date('2030-01-02'),
        endAt: new Date('2030-01-01'),
      }),
      { code: CHECK, constraint: 'events_time_order_chk' },
    );
  });

  it('accepts a tier that is exactly sold out, and round-trips kobo as a number', async () => {
    const organizer = await makeUser();
    const event = await makeEvent(organizer.id);
    const tier = await makeTier(event.id, { capacity: 10, soldCount: 6, reservedCount: 4, priceKobo: 2_500_000_000 });
    expect(tier.priceKobo).toBe(2_500_000_000);
    expect(typeof tier.priceKobo).toBe('number');
  });

  it('rejects overselling: sold + reserved > capacity', async () => {
    const organizer = await makeUser();
    const event = await makeEvent(organizer.id);
    await expectPgFailure(makeTier(event.id, { capacity: 10, soldCount: 6, reservedCount: 5 }), {
      code: CHECK,
      constraint: 'ticket_tiers_inventory_chk',
    });
  });

  it('rejects an UPDATE that would push a tier past capacity', async () => {
    const organizer = await makeUser();
    const event = await makeEvent(organizer.id);
    const tier = await makeTier(event.id, { capacity: 5, soldCount: 5 });
    await expectPgFailure(
      handle.db.update(schema.ticketTiers).set({ reservedCount: sql`${schema.ticketTiers.reservedCount} + 1` }).where(sql`${schema.ticketTiers.id} = ${tier.id}`),
      { code: CHECK, constraint: 'ticket_tiers_inventory_chk' },
    );
  });

  it('rejects negative counts and negative prices', async () => {
    const organizer = await makeUser();
    const event = await makeEvent(organizer.id);
    await expectPgFailure(makeTier(event.id, { soldCount: -1 }), { code: CHECK, constraint: 'ticket_tiers_inventory_chk' });
    await expectPgFailure(makeTier(event.id, { priceKobo: -1 }), { code: CHECK, constraint: 'ticket_tiers_price_chk' });
  });

  it('rejects two tiers with the same name on one event', async () => {
    const organizer = await makeUser();
    const event = await makeEvent(organizer.id);
    await makeTier(event.id, { name: 'VIP' });
    await expectPgFailure(makeTier(event.id, { name: 'VIP' }), { code: UNIQUE, constraint: 'ticket_tiers_event_name_key' });
  });
});

describe('orders, payments and tickets', () => {
  it('rejects a repeated idempotency key for the same customer, but allows it for another customer', async () => {
    const { customer, event, fee } = await orderFixture();
    await makeOrder(customer.id, event.id, fee.id, { idempotencyKey: 'key-1' });
    await expectPgFailure(makeOrder(customer.id, event.id, fee.id, { idempotencyKey: 'key-1' }), {
      code: UNIQUE,
      constraint: 'orders_user_idempotency_key',
    });
    const other = await makeUser();
    await expect(makeOrder(other.id, event.id, fee.id, { idempotencyKey: 'key-1' })).resolves.toBeDefined();
  });

  it('rejects an order whose total is not subtotal + fee', async () => {
    const { customer, event, fee } = await orderFixture();
    await expectPgFailure(makeOrder(customer.id, event.id, fee.id, { totalKobo: 1 }), {
      code: CHECK,
      constraint: 'orders_total_chk',
    });
  });

  it('rejects refunding more than the order total', async () => {
    const { customer, event, fee } = await orderFixture();
    await expectPgFailure(makeOrder(customer.id, event.id, fee.id, { refundedAmountKobo: 1_050_001 }), {
      code: CHECK,
      constraint: 'orders_refunded_chk',
    });
  });

  it('rejects an order item whose line subtotal is not quantity x unit price', async () => {
    const { event, order } = await orderFixture();
    const tier = await makeTier(event.id);
    await expectPgFailure(
      handle.db.insert(schema.orderItems).values({
        orderId: order.id,
        tierId: tier.id,
        tierName: tier.name,
        quantity: 2,
        unitPriceKobo: 500_000,
        lineSubtotalKobo: 999,
      }),
      { code: CHECK, constraint: 'order_items_line_chk' },
    );
  });

  it('rejects a duplicate payment reference', async () => {
    const { order } = await orderFixture();
    const values = { orderId: order.id, reference: 'ref-1', provider: 'paystack', amountKobo: 1_050_000 } as const;
    await handle.db.insert(schema.paymentAttempts).values(values);
    await expectPgFailure(handle.db.insert(schema.paymentAttempts).values(values), {
      code: UNIQUE,
      constraint: 'payment_attempts_reference_key',
    });
  });

  it('deduplicates webhook deliveries per provider event id', async () => {
    const values = { provider: 'paystack', providerEventId: 'evt-1', eventType: 'charge.success', payloadJson: { ok: true } } as const;
    await handle.db.insert(schema.webhookEvents).values(values);
    await expectPgFailure(handle.db.insert(schema.webhookEvents).values(values), {
      code: UNIQUE,
      constraint: 'webhook_events_provider_event_key',
    });
    await expect(handle.db.insert(schema.webhookEvents).values({ ...values, provider: 'paystack_sandbox' })).resolves.toBeDefined();
  });

  it('rejects a duplicate ticket credential code', async () => {
    const { customer, event, order } = await orderFixture();
    const tier = await makeTier(event.id);
    const values = {
      orderId: order.id,
      eventId: event.id,
      tierId: tier.id,
      userId: customer.id,
      holderName: 'Fatima',
      credentialCode: 'CRED-1',
      signature: 'sig',
    };
    await handle.db.insert(schema.tickets).values(values);
    await expectPgFailure(handle.db.insert(schema.tickets).values(values), {
      code: UNIQUE,
      constraint: 'tickets_credential_code_key',
    });
  });
});

describe('finance', () => {
  async function payoutValues() {
    const { admin, event } = await orderFixture();
    return {
      eventId: event.id,
      organizerId: admin.id,
      milestoneType: 'pre_event',
      grossSalesKobo: 1_000_000,
      platformFeesKobo: 50_000,
      amountKobo: 800_000,
      bankSummary: 'GTBank ****6789',
    } as const;
  }

  it('allows only one payout per event milestone', async () => {
    const values = await payoutValues();
    await handle.db.insert(schema.payouts).values(values);
    await expectPgFailure(handle.db.insert(schema.payouts).values(values), {
      code: UNIQUE,
      constraint: 'payouts_event_milestone_key',
    });
    await expect(handle.db.insert(schema.payouts).values({ ...values, milestoneType: 'post_event_reserve' })).resolves.toBeDefined();
  });

  it('rejects a refund whose total is not ticket amount + fee amount', async () => {
    const { customer, event, order } = await orderFixture();
    await expectPgFailure(
      handle.db.insert(schema.refunds).values({
        orderId: order.id,
        eventId: event.id,
        userId: customer.id,
        reason: 'organizer_cancellation',
        ticketAmountKobo: 1_000_000,
        feeAmountKobo: 50_000,
        totalRefundKobo: 1,
      }),
      { code: CHECK, constraint: 'refunds_total_chk' },
    );
  });

  describe('ledger', () => {
    const journal = randomUUID();
    const base = { journalGroupId: journal, description: 'test' };

    it('accepts a balanced journal inserted in one transaction', async () => {
      await handle.db.insert(schema.ledgerEntries).values([
        { ...base, account: 'platform_clearing_asset', debitKobo: 1_050_000 },
        { ...base, account: 'organizer_payable_liability', creditKobo: 1_000_000 },
        { ...base, account: 'platform_fee_revenue', creditKobo: 50_000 },
      ]);
      const rows = await handle.db.select().from(schema.ledgerEntries);
      expect(rows).toHaveLength(3);
      const debits = rows.reduce((sum, row) => sum + row.debitKobo, 0);
      const credits = rows.reduce((sum, row) => sum + row.creditKobo, 0);
      expect(debits).toBe(credits);
    });

    it('rejects an unbalanced journal at commit', async () => {
      await expectPgFailure(
        handle.db.insert(schema.ledgerEntries).values([
          { ...base, account: 'platform_clearing_asset', debitKobo: 1_000 },
          { ...base, account: 'platform_fee_revenue', creditKobo: 999 },
        ]),
        { code: 'P0001', message: /Unbalanced journal/ },
      );
      expect(await handle.db.select().from(schema.ledgerEntries)).toHaveLength(0);
    });

    it('rejects an entry with neither a debit nor a credit, and negative amounts', async () => {
      await expectPgFailure(handle.db.insert(schema.ledgerEntries).values({ ...base, account: 'payout_clearing' }), {
        code: CHECK,
        constraint: 'ledger_entries_amounts_chk',
      });
      await expectPgFailure(
        handle.db.insert(schema.ledgerEntries).values({ ...base, account: 'payout_clearing', debitKobo: -5, creditKobo: 5 }),
        { code: CHECK, constraint: 'ledger_entries_amounts_chk' },
      );
    });

    it('is append-only: UPDATE and DELETE are rejected', async () => {
      await handle.db.insert(schema.ledgerEntries).values([
        { ...base, account: 'platform_clearing_asset', debitKobo: 100 },
        { ...base, account: 'platform_fee_revenue', creditKobo: 100 },
      ]);
      await expectPgFailure(handle.db.update(schema.ledgerEntries).set({ description: 'edited' }), {
        code: RESTRICT,
        message: /append-only/,
      });
      await expectPgFailure(handle.db.delete(schema.ledgerEntries), { code: RESTRICT, message: /append-only/ });
    });
  });

  it('keeps audit logs and fee/settlement policies append-only', async () => {
    const admin = await makeUser();
    await handle.db.insert(schema.auditLogs).values({
      actorId: admin.id,
      actorLabel: 'Admin',
      action: 'fee.update',
      entityType: 'fee_config',
      entityId: 'x',
      justification: 'test',
    });
    await makeFeeConfig(admin.id);
    await handle.db.insert(schema.settlementConfigs).values({
      daysBeforeEvent: 3,
      preEventCapPercent: 80,
      postEventReserveHours: 48,
      updatedBy: admin.id,
    });
    for (const table of [schema.auditLogs, schema.feeConfigs, schema.settlementConfigs]) {
      await expectPgFailure(handle.db.delete(table), { code: RESTRICT, message: /append-only/ });
    }
    await expectPgFailure(handle.db.update(schema.feeConfigs).set({ percentageBasisPoints: 1 }), {
      code: RESTRICT,
      message: /append-only/,
    });
  });

  it('validates fee and settlement ranges', async () => {
    const admin = await makeUser();
    await expectPgFailure(
      handle.db.insert(schema.feeConfigs).values({ percentageBasisPoints: 10_001, fixedKobo: 0, updatedBy: admin.id }),
      { code: CHECK, constraint: 'fee_configs_bps_chk' },
    );
    await expectPgFailure(
      handle.db.insert(schema.settlementConfigs).values({
        daysBeforeEvent: 3,
        preEventCapPercent: 101,
        postEventReserveHours: 48,
        updatedBy: admin.id,
      }),
      { code: CHECK, constraint: 'settlement_configs_cap_chk' },
    );
  });
});

describe('seed', () => {
  it('is idempotent and produces usable demo data', async () => {
    const first = await runSeed(handle.db, 'Test-Password-1!');
    expect(first.usersCreated).toBe(4);
    expect(first.eventsCreated).toBe(3);
    expect(first.tiersCreated).toBe(6);
    expect(first.feeConfigCreated).toBe(true);
    expect(first.settlementConfigCreated).toBe(true);

    const second = await runSeed(handle.db, 'Test-Password-1!');
    expect(second).toEqual({
      usersCreated: 0,
      eventsCreated: 0,
      tiersCreated: 0,
      feeConfigCreated: false,
      settlementConfigCreated: false,
    });

    const counts = await handle.pool.query<{ users: string; events: string; tiers: string; fees: string }>(
      `SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM events) AS events,
              (SELECT count(*) FROM ticket_tiers) AS tiers, (SELECT count(*) FROM fee_configs) AS fees`,
    );
    expect(counts.rows[0]).toEqual({ users: '4', events: '3', tiers: '6', fees: '1' });

    const [admin] = await handle.db.select().from(schema.users).where(sql`${schema.users.email} = 'admin@360events.test'`);
    expect(admin?.adminPermissions).toEqual([...ADMIN_PERMISSIONS]);
    expect(admin?.passwordHash.startsWith('$argon2id$')).toBe(true);
  });
});
