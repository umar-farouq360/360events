import { randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { stepUpSchema } from '@360events/shared';
import { auditLogs, events, feeConfigs, orders, otpTokens, sessions, supportCases, tickets, ticketTiers, users } from '../../db/schema';
import { hashPassword } from '../../lib/password';
import { createTestContext, get, post, sessionCookieOf, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';

const PASSWORD = 'correct-horse-battery';

let ctx: TestContext;

async function startContext(): Promise<TestContext> {
  return createTestContext({
    beforeReady: (app) => {
      app.post(
        '/api/v1/test/sensitive',
        { preHandler: [app.requirePermission('finance:payout:approve'), app.requireStepUp], schema: { body: stepUpSchema } },
        () => ({ done: true }),
      );
      app.get('/api/v1/test/verified-only', { preHandler: [app.requireVerifiedEmail] }, () => ({ done: true }));
    },
  });
}

beforeEach(async () => {
  if (ctx === undefined) ctx = await startContext();
  else await truncateAll(ctx.handle.db);
  ctx.email.sent.length = 0;
  ctx.clock.value = Date.now();
});

afterAll(async () => {
  await ctx.close();
});

interface Registered {
  id: string;
  email: string;
  cookie: string;
}

async function register(email = `user-${randomUUID().slice(0, 8)}@example.com`, verify = false): Promise<Registered> {
  const res = await post(ctx.app, '/api/v1/auth/register', { name: 'Test User', email, password: PASSWORD });
  expect(res.statusCode).toBe(201);
  const cookie = sessionCookieOf(res);
  if (cookie === undefined) throw new Error('no session cookie');
  const id = res.json<{ user: { id: string } }>().user.id;
  if (verify) await verifyEmail(email);
  return { id, email, cookie };
}

async function verifyEmail(email: string): Promise<void> {
  const res = await post(ctx.app, '/api/v1/auth/otp/verify', { email, purpose: 'verify_email', code: ctx.email.lastCode(email) });
  expect(res.statusCode).toBe(200);
}

const totpFor = (secret: string, timestamp = ctx.clock.now()): string =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate({ timestamp });

/** Registers, verifies and enrols TOTP. Returns the base32 secret and a still-valid session. */
async function enrolTotp(user: Registered): Promise<{ secret: string }> {
  const setup = await post(ctx.app, '/api/v1/auth/totp/setup', { password: PASSWORD }, user.cookie);
  expect(setup.statusCode).toBe(200);
  const { secret } = setup.json<{ secret: string }>();
  const enable = await post(ctx.app, '/api/v1/auth/totp/enable', { code: totpFor(secret) }, user.cookie);
  expect(enable.statusCode).toBe(200);
  return { secret };
}

async function makeAdmin(): Promise<Registered> {
  const email = `admin-${randomUUID().slice(0, 8)}@example.com`;
  const user = await register(email, true);
  await ctx.handle.db
    .update(users)
    .set({ roles: ['admin'], adminPermissions: ['finance:payout:approve'] })
    .where(eq(users.id, user.id));
  return user;
}

describe('registration', () => {
  it('creates the account, hashes with Argon2id, sets a hardened session cookie and emails a code', async () => {
    const email = 'fatima@example.com';
    const res = await post(ctx.app, '/api/v1/auth/register', { name: 'Fatima Abdullahi', email: ' Fatima@Example.COM ', password: PASSWORD, phone: '08012345678' });
    expect(res.statusCode).toBe(201);

    const { user } = res.json<{ user: Record<string, unknown> }>();
    expect(user).toMatchObject({ name: 'Fatima Abdullahi', email, roles: ['customer'], adminPermissions: [], emailVerifiedAt: null, totpEnabled: false, organizerStatus: 'none' });
    expect(JSON.stringify(user)).not.toMatch(/password|hash/i);

    const cookie = res.cookies.find((c) => c.name === 'sid_360events');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(cookie?.value.length).toBeGreaterThanOrEqual(43);
    expect(res.headers['cache-control']).toBe('no-store');

    const [row] = await ctx.handle.db.select().from(users).where(eq(users.email, email));
    expect(row?.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(row?.phone).toBe('08012345678');

    expect(ctx.email.countTo(email)).toBe(1);
    expect(ctx.email.lastCode(email)).toMatch(/^\d{6}$/);
  });

  it('stores only a hash of the session token', async () => {
    const user = await register();
    const rows = await ctx.handle.db.select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).not.toBe(user.cookie);
    expect(rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a duplicate email, case-insensitively', async () => {
    await register('dup@example.com');
    const res = await post(ctx.app, '/api/v1/auth/register', { name: 'Other Person', email: 'DUP@example.com', password: PASSWORD });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('EMAIL_TAKEN');
  });

  it('still succeeds if the email provider is down (user can request a new code)', async () => {
    ctx.email.failNext = true;
    const res = await post(ctx.app, '/api/v1/auth/register', { name: 'Test User', email: 'outage@example.com', password: PASSWORD });
    expect(res.statusCode).toBe(201);
    expect(ctx.email.countTo('outage@example.com')).toBe(0);
  });
});

describe('login, sessions and logout', () => {
  it('logs in with correct credentials and issues a NEW session token', async () => {
    const user = await register('login@example.com');
    const res = await post(ctx.app, '/api/v1/auth/login', { email: 'LOGIN@example.com', password: PASSWORD });
    expect(res.statusCode).toBe(200);
    const cookie = sessionCookieOf(res);
    expect(cookie).toBeDefined();
    expect(cookie).not.toBe(user.cookie);
    const me = await get(ctx.app, '/api/v1/auth/me', cookie);
    expect(me.json<{ user: { email: string } }>().user.email).toBe('login@example.com');
  });

  it('gives an identical response for a wrong password and an unknown email (no account enumeration)', async () => {
    await register('real@example.com');
    const wrong = await post(ctx.app, '/api/v1/auth/login', { email: 'real@example.com', password: 'not-the-password' });
    const unknown = await post(ctx.app, '/api/v1/auth/login', { email: 'ghost@example.com', password: 'not-the-password' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.body).toBe(unknown.body);
    expect(wrong.json<{ error: { code: string } }>().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('locks an account after 10 failures, even for the right password', async () => {
    await register('lock@example.com');
    for (let i = 0; i < 10; i += 1) {
      const res = await post(ctx.app, '/api/v1/auth/login', { email: 'lock@example.com', password: `wrong-password-${i}` });
      expect(res.statusCode).toBe(401);
    }
    const locked = await post(ctx.app, '/api/v1/auth/login', { email: 'lock@example.com', password: PASSWORD });
    expect(locked.statusCode).toBe(429);
    expect(locked.json<{ error: { code: string } }>().error.code).toBe('LOGIN_LOCKED');
  });

  it('GET /me needs a valid session', async () => {
    const none = await get(ctx.app, '/api/v1/auth/me');
    expect(none.statusCode).toBe(401);
    expect(none.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' } });
    const forged = await get(ctx.app, '/api/v1/auth/me', 'forged-token-value');
    expect(forged.statusCode).toBe(401);
  });

  it('logout revokes the session server-side and clears the cookie', async () => {
    const user = await register();
    const res = await post(ctx.app, '/api/v1/auth/logout', {}, user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === 'sid_360events')?.value).toBe('');
    expect((await get(ctx.app, '/api/v1/auth/me', user.cookie)).statusCode).toBe(401);
    const [row] = await ctx.handle.db.select().from(sessions);
    expect(row?.revokedAt).not.toBeNull();
  });

  it('sessions expire after 7 days', async () => {
    const user = await register();
    ctx.clock.advance(6 * 24 * 60 * 60 * 1000);
    expect((await get(ctx.app, '/api/v1/auth/me', user.cookie)).statusCode).toBe(200);
    ctx.clock.advance(2 * 24 * 60 * 60 * 1000);
    expect((await get(ctx.app, '/api/v1/auth/me', user.cookie)).statusCode).toBe(401);
  });

  it('requireVerifiedEmail blocks unverified users until they verify', async () => {
    const user = await register('verifyme@example.com');
    const blocked = await get(ctx.app, '/api/v1/test/verified-only', user.cookie);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('EMAIL_NOT_VERIFIED');
    await verifyEmail(user.email);
    expect((await get(ctx.app, '/api/v1/test/verified-only', user.cookie)).statusCode).toBe(200);
  });
});

describe('email OTP', () => {
  it('rejects a wrong code, accepts the right one once, and refuses reuse', async () => {
    const user = await register('otp@example.com');
    const code = ctx.email.lastCode(user.email);
    const wrong = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code: code === '000000' ? '111111' : '000000' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json<{ error: { code: string } }>().error.code).toBe('OTP_INVALID');

    const ok = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code });
    expect(ok.statusCode).toBe(200);
    const me = await get(ctx.app, '/api/v1/auth/me', user.cookie);
    expect(me.json<{ user: { emailVerifiedAt: string | null } }>().user.emailVerifiedAt).not.toBeNull();

    const reuse = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code });
    expect(reuse.statusCode).toBe(400);
  });

  it('stores only a hash of the code', async () => {
    const user = await register('hash@example.com');
    const [token] = await ctx.handle.db.select().from(otpTokens);
    expect(token?.codeHash).not.toContain(ctx.email.lastCode(user.email));
    expect(token?.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('locks the code after 5 wrong guesses, even if the next guess is right', async () => {
    const user = await register('brute@example.com');
    const right = ctx.email.lastCode(user.email);
    const wrong = right === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i += 1) {
      const res = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code: wrong });
      expect(res.statusCode).toBe(400);
    }
    const res = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code: right });
    expect(res.statusCode).toBe(429);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('OTP_ATTEMPTS_EXCEEDED');
  });

  it('codes expire after 10 minutes', async () => {
    const user = await register('expire@example.com');
    const code = ctx.email.lastCode(user.email);
    ctx.clock.advance(10 * 60 * 1000 + 1000);
    const res = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code });
    expect(res.statusCode).toBe(400);
  });

  it('resend: 60 s cooldown, then a fresh code that invalidates the old one', async () => {
    const user = await register('resend@example.com');
    const first = ctx.email.lastCode(user.email);
    await post(ctx.app, '/api/v1/auth/otp/request', { email: user.email, purpose: 'verify_email' });
    expect(ctx.email.countTo(user.email)).toBe(1);

    ctx.clock.advance(61_000);
    const res = await post(ctx.app, '/api/v1/auth/otp/request', { email: user.email, purpose: 'verify_email' });
    expect(res.statusCode).toBe(200);
    expect(ctx.email.countTo(user.email)).toBe(2);
    const second = ctx.email.lastCode(user.email);

    if (second !== first) {
      const old = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code: first });
      expect(old.statusCode).toBe(400);
    }
    const fresh = await post(ctx.app, '/api/v1/auth/otp/verify', { email: user.email, purpose: 'verify_email', code: second });
    expect(fresh.statusCode).toBe(200);
  });

  it('answers 200 and sends nothing for unknown or already-verified emails (no enumeration)', async () => {
    const verified = await register('done@example.com', true);
    ctx.email.sent.length = 0;
    const unknown = await post(ctx.app, '/api/v1/auth/otp/request', { email: 'ghost@example.com', purpose: 'verify_email' });
    const already = await post(ctx.app, '/api/v1/auth/otp/request', { email: verified.email, purpose: 'verify_email' });
    expect(unknown.statusCode).toBe(200);
    expect(already.statusCode).toBe(200);
    expect(unknown.body).toBe(already.body);
    expect(ctx.email.sent).toHaveLength(0);
  });

  it('refuses to redeem a reset code at the verification endpoint', async () => {
    const res = await post(ctx.app, '/api/v1/auth/otp/verify', { email: 'a@b.com', purpose: 'reset_password', code: '123456' });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('WRONG_ENDPOINT');
  });
});

describe('password reset', () => {
  it('needs a verified email: an unverified account gets no reset email', async () => {
    const user = await register('unverified@example.com');
    ctx.email.sent.length = 0;
    const res = await post(ctx.app, '/api/v1/auth/otp/request', { email: user.email, purpose: 'reset_password' });
    expect(res.statusCode).toBe(200);
    expect(ctx.email.sent).toHaveLength(0);
  });

  it('resets the password, revokes every session, notifies the owner, and burns the code', async () => {
    const user = await register('reset@example.com', true);
    ctx.clock.advance(61_000);
    await post(ctx.app, '/api/v1/auth/otp/request', { email: user.email, purpose: 'reset_password' });
    const code = ctx.email.lastCode(user.email);

    const wrong = await post(ctx.app, '/api/v1/auth/password/reset', { email: user.email, code: code === '000000' ? '111111' : '000000', newPassword: 'a-brand-new-password' });
    expect(wrong.statusCode).toBe(400);

    const res = await post(ctx.app, '/api/v1/auth/password/reset', { email: user.email, code, newPassword: 'a-brand-new-password' });
    expect(res.statusCode).toBe(200);

    expect((await get(ctx.app, '/api/v1/auth/me', user.cookie)).statusCode).toBe(401);
    expect((await post(ctx.app, '/api/v1/auth/login', { email: user.email, password: PASSWORD })).statusCode).toBe(401);
    expect((await post(ctx.app, '/api/v1/auth/login', { email: user.email, password: 'a-brand-new-password' })).statusCode).toBe(200);

    expect(ctx.email.sent.at(-1)?.subject).toMatch(/password was changed/i);
    const reuse = await post(ctx.app, '/api/v1/auth/password/reset', { email: user.email, code, newPassword: 'yet-another-password' });
    expect(reuse.statusCode).toBe(400);

    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.password_reset'));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain('a-brand-new-password');
  });

  it('fails the same way for unknown emails', async () => {
    const res = await post(ctx.app, '/api/v1/auth/password/reset', { email: 'ghost@example.com', code: '123456', newPassword: 'a-brand-new-password' });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('OTP_INVALID');
  });
});

describe('TOTP enrolment', () => {
  it('requires a verified email and the correct password', async () => {
    const user = await register('totp1@example.com');
    const unverified = await post(ctx.app, '/api/v1/auth/totp/setup', { password: PASSWORD }, user.cookie);
    expect(unverified.statusCode).toBe(403);
    await verifyEmail(user.email);
    const wrong = await post(ctx.app, '/api/v1/auth/totp/setup', { password: 'not-my-password' }, user.cookie);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json<{ error: { code: string } }>().error.code).toBe('INVALID_PASSWORD');
    expect((await post(ctx.app, '/api/v1/auth/totp/setup', { password: PASSWORD })).statusCode).toBe(401);
  });

  it('returns an otpauth URL, stores the secret ENCRYPTED, and only activates after a valid code', async () => {
    const user = await register('totp2@example.com', true);
    const setup = await post(ctx.app, '/api/v1/auth/totp/setup', { password: PASSWORD }, user.cookie);
    const { secret, otpauthUrl } = setup.json<{ secret: string; otpauthUrl: string }>();
    expect(otpauthUrl).toContain('otpauth://totp/');
    expect(otpauthUrl).toContain('issuer=360Events');
    expect(otpauthUrl).toContain(`secret=${secret}`);

    const [pending] = await ctx.handle.db.select().from(users).where(eq(users.id, user.id));
    expect(pending?.totpEnabled).toBe(false);
    expect(pending?.totpSecretEnc).toBeTruthy();
    expect(pending?.totpSecretEnc).not.toContain(secret);

    const bad = await post(ctx.app, '/api/v1/auth/totp/enable', { code: totpFor(secret) === '000000' ? '111111' : '000000' }, user.cookie);
    expect(bad.statusCode).toBe(400);
    expect(bad.json<{ error: { code: string } }>().error.code).toBe('TOTP_INVALID');

    const ok = await post(ctx.app, '/api/v1/auth/totp/enable', { code: totpFor(secret) }, user.cookie);
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ user: { totpEnabled: boolean } }>().user.totpEnabled).toBe(true);

    const again = await post(ctx.app, '/api/v1/auth/totp/setup', { password: PASSWORD }, user.cookie);
    expect(again.statusCode).toBe(409);

    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'auth.totp_enabled'));
    expect(audit).toHaveLength(1);
  });

  it('enabling signs out other devices but keeps the current session', async () => {
    const user = await register('totp3@example.com', true);
    const other = await post(ctx.app, '/api/v1/auth/login', { email: user.email, password: PASSWORD });
    const otherCookie = sessionCookieOf(other);
    await enrolTotp(user);
    expect((await get(ctx.app, '/api/v1/auth/me', user.cookie)).statusCode).toBe(200);
    expect((await get(ctx.app, '/api/v1/auth/me', otherCookie)).statusCode).toBe(401);
  });
});

describe('step-up (password + TOTP) on sensitive routes', () => {
  const sensitive = (cookie: string | undefined, body: Record<string, string>) => post(ctx.app, '/api/v1/test/sensitive', body, cookie);

  it('denies anonymous callers and admins lacking the permission before step-up even runs', async () => {
    expect((await sensitive(undefined, { password: PASSWORD, totpCode: '123456' })).statusCode).toBe(401);
    const customer = await register('cust@example.com', true);
    const res = await sensitive(customer.cookie, { password: PASSWORD, totpCode: '123456' });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('FORBIDDEN');
  });

  it('rejects an admin who has not enrolled an authenticator app', async () => {
    const admin = await makeAdmin();
    const res = await sensitive(admin.cookie, { password: PASSWORD, totpCode: '123456' });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('MFA_NOT_ENROLLED');
  });

  it('accepts the right password + code once; rejects a replay; accepts the next time-step', async () => {
    const admin = await makeAdmin();
    const { secret } = await enrolTotp(admin);

    ctx.clock.advance(30_000);
    const code = totpFor(secret);
    const first = await sensitive(admin.cookie, { password: PASSWORD, totpCode: code });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ done: true });

    const replay = await sensitive(admin.cookie, { password: PASSWORD, totpCode: code });
    expect(replay.statusCode).toBe(403);
    expect(replay.json<{ error: { code: string } }>().error.code).toBe('STEP_UP_FAILED');

    ctx.clock.advance(30_000);
    expect((await sensitive(admin.cookie, { password: PASSWORD, totpCode: totpFor(secret) })).statusCode).toBe(200);
  });

  it('a stolen session alone is not enough: wrong password or wrong code fails with one generic error', async () => {
    const admin = await makeAdmin();
    const { secret } = await enrolTotp(admin);
    ctx.clock.advance(30_000);
    const wrongPassword = await sensitive(admin.cookie, { password: 'guess-guess-guess', totpCode: totpFor(secret) });
    const wrongCode = await sensitive(admin.cookie, { password: PASSWORD, totpCode: '000000' === totpFor(secret) ? '111111' : '000000' });
    expect(wrongPassword.statusCode).toBe(403);
    expect(wrongPassword.body).toBe(wrongCode.body);
  });

  it('rejects a body missing the step-up fields', async () => {
    const admin = await makeAdmin();
    const res = await sensitive(admin.cookie, {});
    expect(res.statusCode).toBe(400);
  });

  it('locks step-up for a user after 5 failures (15 min), even with correct credentials', async () => {
    const admin = await makeAdmin();
    const { secret } = await enrolTotp(admin);
    ctx.clock.advance(30_000);
    for (let i = 0; i < 5; i += 1) {
      expect((await sensitive(admin.cookie, { password: 'wrong-wrong-wrong', totpCode: '000000' })).statusCode).toBe(403);
    }
    const locked = await sensitive(admin.cookie, { password: PASSWORD, totpCode: totpFor(secret) });
    expect(locked.statusCode).toBe(429);
    expect(locked.json<{ error: { code: string } }>().error.code).toBe('STEP_UP_LOCKED');
    ctx.clock.advance(16 * 60 * 1000);
    expect((await sensitive(admin.cookie, { password: PASSWORD, totpCode: totpFor(secret) })).statusCode).toBe(200);
  });

  it('disabling TOTP itself needs step-up, then clears the secret', async () => {
    const user = await register('disable@example.com', true);
    const { secret } = await enrolTotp(user);
    const denied = await post(ctx.app, '/api/v1/auth/totp/disable', { password: PASSWORD, totpCode: '000000' }, user.cookie);
    expect(denied.statusCode).toBe(403);
    ctx.clock.advance(30_000);
    const ok = await post(ctx.app, '/api/v1/auth/totp/disable', { password: PASSWORD, totpCode: totpFor(secret) }, user.cookie);
    expect(ok.statusCode).toBe(200);
    const [row] = await ctx.handle.db.select().from(users).where(eq(users.id, user.id));
    expect(row).toMatchObject({ totpEnabled: false, totpSecretEnc: null });
  });
});

describe('account deletion (NDPR, DEC-015)', () => {
  async function seedTicket(userId: string, organizerId: string, endsInMs: number, ticketStatus: 'issued' | 'revoked' = 'issued') {
    const handle = ctx.handle.db;
    const [fee] = await handle.insert(feeConfigs).values({ percentageBasisPoints: 500, fixedKobo: 0, updatedBy: organizerId }).returning();
    const [event] = await handle
      .insert(events)
      .values({
        organizerId,
        title: 'Test Event',
        slug: `event-${randomUUID()}`,
        category: 'Music',
        city: 'Lagos',
        venue: 'Venue',
        status: 'published',
        startAt: new Date(ctx.clock.now() + endsInMs - 3_600_000),
        endAt: new Date(ctx.clock.now() + endsInMs),
      })
      .returning();
    const [tier] = await handle
      .insert(ticketTiers)
      .values({ eventId: event!.id, name: 'Regular', priceKobo: 500_000, capacity: 10, salesStartAt: new Date(ctx.clock.now() - 1000), salesEndAt: new Date(ctx.clock.now() + 1000) })
      .returning();
    const [order] = await handle
      .insert(orders)
      .values({
        userId,
        eventId: event!.id,
        subtotalKobo: 500_000,
        feeKobo: 25_000,
        totalKobo: 525_000,
        feeSnapshotId: fee!.id,
        feePercentageBps: 500,
        reservationExpiresAt: new Date(ctx.clock.now() + 600_000),
        idempotencyKey: randomUUID(),
        status: 'confirmed',
      })
      .returning();
    const [ticket] = await handle
      .insert(tickets)
      .values({ orderId: order!.id, eventId: event!.id, tierId: tier!.id, userId, holderName: 'Holder', credentialCode: randomUUID(), signature: 'sig', status: ticketStatus })
      .returning();
    return { order: order!, ticket: ticket! };
  }

  it('requires the current password', async () => {
    const user = await register('del1@example.com', true);
    const res = await post(ctx.app, '/api/v1/auth/account/delete', { password: 'not-my-password' }, user.cookie);
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('INVALID_PASSWORD');
  });

  it('is BLOCKED while the user holds a valid ticket to an upcoming event', async () => {
    const organizer = await register('org@example.com', true);
    const user = await register('del2@example.com', true);
    const { ticket } = await seedTicket(user.id, organizer.id, 7 * 24 * 3_600_000);
    const res = await post(ctx.app, '/api/v1/auth/account/delete', { password: PASSWORD }, user.cookie);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string; details: { reasons: string[] } } }>().error).toMatchObject({
      code: 'ACCOUNT_DELETION_BLOCKED',
      details: { reasons: ['VALID_TICKETS_FOR_UPCOMING_EVENT'] },
    });
    const [still] = await ctx.handle.db.select().from(users).where(eq(users.id, user.id));
    expect(still?.anonymizedAt).toBeNull();
    expect(ticket.id).toBeTruthy();
  });

  it('is blocked by an unresolved support case, and by being an admin', async () => {
    const user = await register('del3@example.com', true);
    await ctx.handle.db.insert(supportCases).values({ userId: user.id, subject: 'Where is my ticket', message: 'I never received it', status: 'open' });
    const res = await post(ctx.app, '/api/v1/auth/account/delete', { password: PASSWORD }, user.cookie);
    expect(res.json<{ error: { details: { reasons: string[] } } }>().error.details.reasons).toEqual(['UNRESOLVED_DISPUTE']);

    const admin = await makeAdmin();
    const adminRes = await post(ctx.app, '/api/v1/auth/account/delete', { password: PASSWORD }, admin.cookie);
    expect(adminRes.json<{ error: { details: { reasons: string[] } } }>().error.details.reasons).toContain('ADMIN_ACCOUNT');
  });

  it('anonymises PII, revokes sessions, deletes OTPs, keeps orders/tickets, audits, and emails a confirmation', async () => {
    const organizer = await register('org2@example.com', true);
    const user = await register('del4@example.com', true);
    // An ended event: the ticket no longer blocks deletion.
    const { order, ticket } = await seedTicket(user.id, organizer.id, -2 * 24 * 3_600_000);
    const secondSession = sessionCookieOf(await post(ctx.app, '/api/v1/auth/login', { email: user.email, password: PASSWORD }));
    ctx.email.sent.length = 0;

    const res = await post(ctx.app, '/api/v1/auth/account/delete', { password: PASSWORD }, user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === 'sid_360events')?.value).toBe('');

    const [row] = await ctx.handle.db.select().from(users).where(eq(users.id, user.id));
    expect(row).toMatchObject({ name: 'Deleted User', email: `deleted_user_${user.id}@deleted.invalid`, phone: null, roles: ['customer'], totpEnabled: false });
    expect(row?.anonymizedAt).not.toBeNull();
    expect(row?.passwordHash.startsWith('!anonymized')).toBe(true);

    expect((await get(ctx.app, '/api/v1/auth/me', user.cookie)).statusCode).toBe(401);
    expect((await get(ctx.app, '/api/v1/auth/me', secondSession)).statusCode).toBe(401);
    expect((await post(ctx.app, '/api/v1/auth/login', { email: user.email, password: PASSWORD })).statusCode).toBe(401);
    expect(await ctx.handle.db.select().from(otpTokens).where(eq(otpTokens.userId, user.id))).toHaveLength(0);

    const [keptOrder] = await ctx.handle.db.select().from(orders).where(eq(orders.id, order.id));
    const [keptTicket] = await ctx.handle.db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(keptOrder?.userId).toBe(user.id);
    expect(keptTicket?.userId).toBe(user.id);

    const audit = await ctx.handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'account.anonymized'), eq(auditLogs.entityId, user.id)));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain('del4@example.com');

    expect(ctx.email.sent).toHaveLength(1);
    expect(ctx.email.sent[0]?.to).toBe('del4@example.com');
    // The freed address can register again as a brand-new account.
    expect((await post(ctx.app, '/api/v1/auth/register', { name: 'Back Again', email: 'del4@example.com', password: PASSWORD })).statusCode).toBe(201);
  });
});
