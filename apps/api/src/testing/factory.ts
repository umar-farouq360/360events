import { randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import type { AdminPermission, EventCategory, EventCity, EventStatus, OrganizerStatus, UserRole } from '@360events/shared';
import { ADMIN_PERMISSIONS } from '@360events/shared';
import { events, feeConfigs, settlementConfigs, ticketTiers, users } from '../db/schema';
import { encryptSecret, hmacSha256Hex, randomToken } from '../lib/crypto';
import { hashPassword } from '../lib/password';
import { sessions } from '../db/schema';
import type { TestContext } from './app';

export const PASSWORD = 'correct-horse-battery';
let passwordHash: Promise<string> | undefined;

export interface TestUser {
  id: string;
  email: string;
  name: string;
  cookie: string;
  /** Only set for users created with `totp: true`. */
  totpSecret?: string;
}

export interface UserOptions {
  email?: string;
  name?: string;
  roles?: UserRole[];
  permissions?: AdminPermission[];
  organizerStatus?: OrganizerStatus;
  verified?: boolean;
  totp?: boolean;
}

/** Inserts a user and a live session directly (no HTTP, no Argon2 per user), returning the cookie value. */
export async function createUser(ctx: TestContext, options: UserOptions = {}): Promise<TestUser> {
  passwordHash ??= hashPassword(PASSWORD);
  const id = randomUUID();
  const email = options.email ?? `u-${id.slice(0, 8)}@example.com`;
  const secret = options.totp === true ? new OTPAuth.Secret({ size: 20 }).base32 : undefined;
  await ctx.handle.db.insert(users).values({
    id,
    name: options.name ?? 'Test User',
    email,
    passwordHash: await passwordHash,
    roles: options.roles ?? ['customer'],
    adminPermissions: options.permissions ?? [],
    organizerStatus: options.organizerStatus ?? 'none',
    emailVerifiedAt: options.verified === false ? null : new Date(),
    ...(secret === undefined
      ? {}
      : { totpEnabled: true, totpSecretEnc: encryptSecret(secret, ctx.config.keys.encryption, `totp:${id}`) }),
  });
  const token = randomToken(32);
  await ctx.handle.db.insert(sessions).values({
    userId: id,
    tokenHash: hmacSha256Hex(ctx.config.keys.hmac, `session:${token}`),
    expiresAt: new Date(ctx.clock.now() + 30 * 24 * 3_600_000),
  });
  return { id, email, name: options.name ?? 'Test User', cookie: token, ...(secret === undefined ? {} : { totpSecret: secret }) };
}

export const createAdmin = (ctx: TestContext, permissions: AdminPermission[] = [...ADMIN_PERMISSIONS]): Promise<TestUser> =>
  createUser(ctx, { roles: ['admin'], permissions, totp: true });

export const createOrganizer = (ctx: TestContext, options: UserOptions = {}): Promise<TestUser> =>
  createUser(ctx, { roles: ['customer', 'organizer'], organizerStatus: 'active', ...options });

/**
 * Password + a fresh TOTP code for the admin's next sensitive action. Each call moves the fake clock one
 * TOTP step forward, because a used code can never be accepted twice (replay guard).
 */
export function stepUp(ctx: TestContext, user: TestUser): { password: string; totpCode: string } {
  if (user.totpSecret === undefined) throw new Error('user has no TOTP secret');
  ctx.clock.advance(31_000);
  const totpCode = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(user.totpSecret), digits: 6, period: 30, algorithm: 'SHA1' }).generate({
    timestamp: ctx.clock.now(),
  });
  return { password: PASSWORD, totpCode };
}

export async function seedPolicies(ctx: TestContext, actorId: string, fee = { percentageBasisPoints: 500, fixedKobo: 0 }): Promise<{ feeId: string }> {
  const [feeRow] = await ctx.handle.db
    .insert(feeConfigs)
    .values({ ...fee, updatedBy: actorId, effectiveFrom: new Date(ctx.clock.now() - 86_400_000) })
    .returning();
  await ctx.handle.db.insert(settlementConfigs).values({
    daysBeforeEvent: 3,
    preEventCapPercent: 80,
    postEventReserveHours: 48,
    minimumPayoutKobo: 200_000,
    updatedBy: actorId,
    effectiveFrom: new Date(ctx.clock.now() - 86_400_000),
  });
  return { feeId: feeRow!.id };
}

export interface TierSpec {
  name?: string;
  priceKobo?: number;
  capacity?: number;
  maxPerOrder?: number;
}

export interface EventSpec {
  status?: EventStatus;
  startInHours?: number;
  durationHours?: number;
  slug?: string;
  title?: string;
  category?: EventCategory;
  city?: EventCity;
  tiers?: TierSpec[];
}

/** Direct DB insert of an event with tiers, for tests that start from an already-published event. */
export async function createEvent(ctx: TestContext, organizerId: string, spec: EventSpec = {}) {
  const startAt = new Date(ctx.clock.now() + (spec.startInHours ?? 24 * 14) * 3_600_000);
  const endAt = new Date(startAt.getTime() + (spec.durationHours ?? 5) * 3_600_000);
  const [event] = await ctx.handle.db
    .insert(events)
    .values({
      organizerId,
      title: spec.title ?? 'Lagos Live',
      slug: spec.slug ?? `event-${randomUUID().slice(0, 8)}`,
      description: 'A great night out in Lagos.',
      category: spec.category ?? 'Music',
      city: spec.city ?? 'Lagos',
      venue: 'Landmark Centre',
      status: spec.status ?? 'published',
      startAt,
      endAt,
    })
    .returning();
  const tierSpecs = spec.tiers ?? [{}];
  const tiers = await ctx.handle.db
    .insert(ticketTiers)
    .values(
      tierSpecs.map((tier, index) => ({
        eventId: event!.id,
        name: tier.name ?? `Tier ${index + 1}`,
        priceKobo: tier.priceKobo ?? 500_000,
        capacity: tier.capacity ?? 100,
        maxPerOrder: tier.maxPerOrder ?? 10,
        // Valid for past events too: the window always opens before it closes.
        salesStartAt: new Date(Math.min(ctx.clock.now(), startAt.getTime()) - 86_400_000),
        salesEndAt: new Date(endAt.getTime() - 3_600_000),
      })),
    )
    .returning();
  return { event: event!, tiers };
}

export interface Purchase {
  orderId: string;
  totalKobo: number;
  reference?: string;
}

/** Places a pending order through the real API. */
export async function placeOrder(
  ctx: TestContext,
  user: TestUser,
  eventId: string,
  items: { tierId: string; quantity: number }[],
  expectedTotalKobo: number,
  key: string = randomUUID(),
) {
  const { post } = await import('./app');
  return post(ctx.app, '/api/v1/orders', { eventId, items, expectedTotalKobo, idempotencyKey: key }, user.cookie);
}

/** A fully paid, confirmed purchase made through the real order + payment endpoints. */
export async function buyConfirmed(ctx: TestContext, user: TestUser, eventId: string, tierId: string, quantity: number) {
  const { get, post } = await import('./app');
  const quote = (await post(ctx.app, '/api/v1/orders/quote', { eventId, items: [{ tierId, quantity }] })).json<{ totalKobo: number }>();
  const created = await placeOrder(ctx, user, eventId, [{ tierId, quantity }], quote.totalKobo);
  const order = created.json<{ order: { id: string; status: string; totalKobo: number } }>().order;
  if (order.status === 'confirmed') return { orderId: order.id, totalKobo: order.totalKobo, reference: null as string | null };
  const reference = (await post(ctx.app, `/api/v1/orders/${order.id}/pay`, {}, user.cookie)).json<{ reference: string }>().reference;
  ctx.payments.setTransaction(reference, { amountKobo: order.totalKobo });
  await get(ctx.app, `/api/v1/payments/verify?reference=${reference}`, user.cookie);
  return { orderId: order.id, totalKobo: order.totalKobo, reference };
}

/** The approved organizer application payouts need for bank details. */
export async function createApprovedApplication(ctx: TestContext, organizerId: string): Promise<void> {
  const { organizerApplications } = await import('../db/schema');
  await ctx.handle.db.insert(organizerApplications).values({
    userId: organizerId,
    accountType: 'business',
    legalName: 'Chinedu Okafor',
    businessName: 'Okafor Live Ltd',
    phone: '08012345678',
    cacNumber: 'RC1234567',
    tin: '12345678-0001',
    bankCode: '058',
    bankName: 'Guaranty Trust Bank',
    accountNumber: '0123456789',
    resolvedAccountName: 'OKAFOR LIVE LTD',
    nubanVerified: true,
    status: 'approved',
  });
}
