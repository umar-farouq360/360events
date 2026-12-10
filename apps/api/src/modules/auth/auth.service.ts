import { randomBytes, randomInt } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, or, lt, sql } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import { normalizeEmail, type OtpPurpose, type PublicUser } from '@360events/shared';
import type { AppConfig } from '../../config';
import type { Database } from '../../db/client';
import {
  events,
  organizerApplications,
  otpTokens,
  payouts,
  refunds,
  supportCases,
  tickets,
  users,
} from '../../db/schema';
import { recordAudit, type RequestContext } from '../../lib/audit';
import { decryptSecret, encryptSecret, hmacSha256Hex, safeEqual } from '../../lib/crypto';
import { AppError, badRequest, conflict, forbidden, tooManyRequests } from '../../lib/errors';
import { FailureLimiter } from '../../lib/failure-limiter';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../../lib/password';
import { isUniqueViolation } from '../../lib/pg-errors';
import type { EmailMessage, EmailProvider } from '../../providers';
import { accountDeletedEmail, otpEmail, passwordChangedEmail } from './emails';
import { SessionService } from './sessions';
import type { AuthUser } from './types';

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_ISSUER = '360Events';

type UserRow = typeof users.$inferSelect;

export interface AuthServiceDeps {
  db: Database;
  config: AppConfig;
  email: EmailProvider;
  sessions: SessionService;
  logger: { error(obj: Record<string, unknown>, msg: string): void };
  /** Injectable clock (ms) so expiry and TOTP windows are testable. */
  now?: () => number;
  loginLimiter?: FailureLimiter;
  stepUpLimiter?: FailureLimiter;
}

export interface SessionResult {
  user: PublicUser;
  token: string;
  expiresAt: Date;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    ...(row.phone === null ? {} : { phone: row.phone }),
    roles: row.roles,
    adminPermissions: row.adminPermissions,
    emailVerifiedAt: row.emailVerifiedAt?.toISOString() ?? null,
    totpEnabled: row.totpEnabled,
    organizerStatus: row.organizerStatus,
    anonymizedAt: row.anonymizedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export class AuthService {
  private readonly now: () => number;
  private readonly loginLimiter: FailureLimiter;
  private readonly stepUpLimiter: FailureLimiter;

  constructor(private readonly deps: AuthServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.loginLimiter = deps.loginLimiter ?? new FailureLimiter(10, 15 * 60 * 1000, this.now);
    this.stepUpLimiter = deps.stepUpLimiter ?? new FailureLimiter(5, 15 * 60 * 1000, this.now);
  }

  private get db(): Database {
    return this.deps.db;
  }

  private async findByEmail(email: string): Promise<UserRow | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.email, normalizeEmail(email))).limit(1);
    return row;
  }

  private async getUser(id: string): Promise<UserRow> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    if (row === undefined) throw new AppError('UNAUTHENTICATED', 'Please sign in to continue.', 401);
    return row;
  }

  /** Email delivery must never break the request or leak whether an address exists. */
  private async sendQuietly(message: EmailMessage): Promise<void> {
    try {
      await this.deps.email.send(message);
    } catch (error: unknown) {
      this.deps.logger.error({ err: error, subject: message.subject }, 'email delivery failed');
    }
  }

  /* ───────────── registration & login ───────────── */

  async register(
    input: { name: string; email: string; password: string; phone?: string | undefined },
    ctx: RequestContext,
  ): Promise<SessionResult> {
    const email = normalizeEmail(input.email);
    if ((await this.findByEmail(email)) !== undefined) {
      throw conflict('EMAIL_TAKEN', 'An account with this email already exists.');
    }
    const passwordHash = await hashPassword(input.password);

    let created: UserRow;
    try {
      const [row] = await this.db
        .insert(users)
        .values({ name: input.name, email, phone: input.phone ?? null, passwordHash })
        .returning();
      if (row === undefined) throw new Error('user insert returned no row');
      created = row;
    } catch (error: unknown) {
      if (isUniqueViolation(error)) throw conflict('EMAIL_TAKEN', 'An account with this email already exists.');
      throw error;
    }

    await this.issueOtp(created, 'verify_email');
    const session = await this.deps.sessions.create(created.id, ctx);
    return { user: toPublicUser(created), ...session };
  }

  async login(input: { email: string; password: string }, ctx: RequestContext): Promise<SessionResult> {
    const email = normalizeEmail(input.email);
    if (this.loginLimiter.isLocked(email)) {
      throw tooManyRequests('LOGIN_LOCKED', 'Too many failed attempts. Try again in 15 minutes or reset your password.');
    }

    const user = await this.findByEmail(email);
    let valid = false;
    if (user === undefined || user.anonymizedAt !== null) {
      await verifyAgainstDummy(input.password);
    } else {
      valid = await verifyPassword(user.passwordHash, input.password);
    }
    if (!valid || user === undefined) {
      this.loginLimiter.recordFailure(email);
      throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password.', 401);
    }

    this.loginLimiter.reset(email);
    const session = await this.deps.sessions.create(user.id, ctx);
    return { user: toPublicUser(user), ...session };
  }

  async getProfile(userId: string): Promise<PublicUser> {
    return toPublicUser(await this.getUser(userId));
  }

  /* ───────────── email OTP ───────────── */

  private otpHash(userId: string, purpose: OtpPurpose, code: string): string {
    return hmacSha256Hex(this.deps.config.keys.hmac, `otp:${userId}:${purpose}:${code}`);
  }

  private async issueOtp(user: UserRow, purpose: OtpPurpose): Promise<void> {
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const nowDate = new Date(this.now());
    await this.db.transaction(async (tx) => {
      // Only the newest code is ever valid.
      await tx
        .update(otpTokens)
        .set({ consumedAt: nowDate })
        .where(and(eq(otpTokens.userId, user.id), eq(otpTokens.purpose, purpose), isNull(otpTokens.consumedAt)));
      await tx.insert(otpTokens).values({
        userId: user.id,
        email: user.email,
        purpose,
        codeHash: this.otpHash(user.id, purpose, code),
        // Same time source for created/expires/consumed, so the resend cooldown and expiry agree.
        createdAt: nowDate,
        expiresAt: new Date(nowDate.getTime() + OTP_TTL_MS),
      });
    });
    await this.sendQuietly(otpEmail(user.email, purpose, code, OTP_TTL_MS / 60_000));
  }

  /**
   * Always resolves the same way, whether or not the account exists, so the endpoint cannot be used
   * to discover registered emails. Password recovery additionally requires a verified email (§3.1).
   */
  async requestOtp(emailInput: string, purpose: OtpPurpose): Promise<void> {
    const user = await this.findByEmail(emailInput);
    if (user === undefined || user.anonymizedAt !== null) return;
    if (purpose === 'verify_email' && user.emailVerifiedAt !== null) return;
    if (purpose === 'reset_password' && user.emailVerifiedAt === null) return;

    const [latest] = await this.db
      .select({ createdAt: otpTokens.createdAt })
      .from(otpTokens)
      .where(and(eq(otpTokens.userId, user.id), eq(otpTokens.purpose, purpose)))
      .orderBy(desc(otpTokens.createdAt))
      .limit(1);
    if (latest !== undefined && this.now() - latest.createdAt.getTime() < OTP_RESEND_COOLDOWN_MS) return;

    await this.issueOtp(user, purpose);
  }

  /** Checks a code and burns one attempt. Returns the token id; the caller consumes it in its own transaction. */
  private async checkOtp(userId: string, purpose: OtpPurpose, code: string): Promise<string> {
    const invalid = badRequest('OTP_INVALID', 'That code is incorrect or has expired.');
    const [token] = await this.db
      .select()
      .from(otpTokens)
      .where(
        and(
          eq(otpTokens.userId, userId),
          eq(otpTokens.purpose, purpose),
          isNull(otpTokens.consumedAt),
          gt(otpTokens.expiresAt, new Date(this.now())),
        ),
      )
      .orderBy(desc(otpTokens.createdAt))
      .limit(1);
    if (token === undefined) throw invalid;

    // Count the attempt BEFORE comparing, atomically, so parallel guesses cannot exceed the limit.
    const bumped = await this.db
      .update(otpTokens)
      .set({ attempts: sql`${otpTokens.attempts} + 1` })
      .where(and(eq(otpTokens.id, token.id), lt(otpTokens.attempts, OTP_MAX_ATTEMPTS)))
      .returning({ id: otpTokens.id });
    if (bumped.length === 0) {
      throw tooManyRequests('OTP_ATTEMPTS_EXCEEDED', 'Too many incorrect attempts. Request a new code.');
    }
    if (!safeEqual(this.otpHash(userId, purpose, code), token.codeHash)) throw invalid;
    return token.id;
  }

  private async consumeOtp(executor: Pick<Database, 'update'>, tokenId: string): Promise<void> {
    const consumed = await executor
      .update(otpTokens)
      .set({ consumedAt: new Date(this.now()) })
      .where(and(eq(otpTokens.id, tokenId), isNull(otpTokens.consumedAt)))
      .returning({ id: otpTokens.id });
    if (consumed.length === 0) throw badRequest('OTP_INVALID', 'That code is incorrect or has expired.');
  }

  async verifyEmail(emailInput: string, code: string): Promise<void> {
    const user = await this.findByEmail(emailInput);
    if (user === undefined || user.anonymizedAt !== null) {
      throw badRequest('OTP_INVALID', 'That code is incorrect or has expired.');
    }
    const tokenId = await this.checkOtp(user.id, 'verify_email', code);
    await this.db.transaction(async (tx) => {
      await this.consumeOtp(tx, tokenId);
      await tx
        .update(users)
        .set({ emailVerifiedAt: new Date(this.now()) })
        .where(and(eq(users.id, user.id), isNull(users.emailVerifiedAt)));
    });
  }

  /* ───────────── password reset ───────────── */

  async resetPassword(
    input: { email: string; code: string; newPassword: string },
    ctx: RequestContext,
  ): Promise<void> {
    const user = await this.findByEmail(input.email);
    if (user === undefined || user.anonymizedAt !== null || user.emailVerifiedAt === null) {
      throw badRequest('OTP_INVALID', 'That code is incorrect or has expired.');
    }
    const tokenId = await this.checkOtp(user.id, 'reset_password', input.code);
    const passwordHash = await hashPassword(input.newPassword);

    await this.db.transaction(async (tx) => {
      await this.consumeOtp(tx, tokenId);
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      // §5.1: security-sensitive change, so every existing session is revoked.
      await this.deps.sessions.revokeAllForUser(tx, user.id);
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'user', action: 'auth.password_reset', entityType: 'user', entityId: user.id },
        ctx,
      );
    });
    this.loginLimiter.reset(user.email);
    await this.sendQuietly(passwordChangedEmail(user.email));
  }

  /* ───────────── TOTP ───────────── */

  private totpContext(userId: string): string {
    return `totp:${userId}`;
  }

  private buildTotp(row: UserRow, base32Secret: string): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: TOTP_ISSUER,
      label: row.email,
      algorithm: 'SHA1',
      digits: 6,
      period: TOTP_PERIOD_SECONDS,
      secret: OTPAuth.Secret.fromBase32(base32Secret),
    });
  }

  private async requirePassword(row: UserRow, password: string): Promise<void> {
    if (!(await verifyPassword(row.passwordHash, password))) {
      throw forbidden('INVALID_PASSWORD', 'That password is incorrect.');
    }
  }

  /**
   * Validates a code (±1 step for clock drift) and records the step so the same code can never be
   * accepted twice, even from two parallel requests (atomic conditional UPDATE).
   */
  private async consumeTotpCode(row: UserRow, code: string): Promise<boolean> {
    if (row.totpSecretEnc === null) return false;
    const secret = decryptSecret(row.totpSecretEnc, this.deps.config.keys.encryption, this.totpContext(row.id));
    const timestamp = this.now();
    const delta = this.buildTotp(row, secret).validate({ token: code, timestamp, window: 1 });
    if (delta === null) return false;
    const step = Math.floor(timestamp / 1000 / TOTP_PERIOD_SECONDS) + delta;
    const updated = await this.db
      .update(users)
      .set({ totpLastUsedStep: step })
      .where(and(eq(users.id, row.id), or(isNull(users.totpLastUsedStep), lt(users.totpLastUsedStep, step))))
      .returning({ id: users.id });
    return updated.length === 1;
  }

  /** Step 1 of enrolment: needs the password, returns the secret once. Not active until confirmed. */
  async setupTotp(user: AuthUser, password: string): Promise<{ secret: string; otpauthUrl: string }> {
    const row = await this.getUser(user.id);
    if (row.emailVerifiedAt === null) throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your email first.');
    await this.requirePassword(row, password);
    if (row.totpEnabled) throw conflict('TOTP_ALREADY_ENABLED', 'Authenticator app is already enabled.');

    const secret = new OTPAuth.Secret({ size: 20 });
    await this.db
      .update(users)
      .set({
        totpSecretEnc: encryptSecret(secret.base32, this.deps.config.keys.encryption, this.totpContext(row.id)),
        totpLastUsedStep: null,
      })
      .where(eq(users.id, row.id));
    return { secret: secret.base32, otpauthUrl: this.buildTotp(row, secret.base32).toString() };
  }

  /** Step 2: the first valid code activates TOTP and signs out every other session. */
  async enableTotp(user: AuthUser, code: string, ctx: RequestContext): Promise<PublicUser> {
    const row = await this.getUser(user.id);
    if (row.totpEnabled) throw conflict('TOTP_ALREADY_ENABLED', 'Authenticator app is already enabled.');
    if (row.totpSecretEnc === null) throw badRequest('TOTP_NOT_STARTED', 'Start authenticator setup first.');
    if (!(await this.consumeTotpCode(row, code))) {
      throw badRequest('TOTP_INVALID', 'That authenticator code is incorrect.');
    }
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ totpEnabled: true }).where(eq(users.id, row.id));
      await this.deps.sessions.revokeAllForUser(tx, row.id, user.sessionId);
      await recordAudit(
        tx,
        { actorId: row.id, actorLabel: 'user', action: 'auth.totp_enabled', entityType: 'user', entityId: row.id },
        ctx,
      );
    });
    return toPublicUser(await this.getUser(row.id));
  }

  /**
   * Password re-entry + current TOTP code (§19.3). Throttled per user: 5 failures in 15 minutes
   * locks step-up for that user. Replays of a used code are rejected.
   */
  async verifyStepUp(userId: string, input: { password: string; totpCode: string }): Promise<void> {
    const key = `stepup:${userId}`;
    if (this.stepUpLimiter.isLocked(key)) {
      throw tooManyRequests('STEP_UP_LOCKED', 'Too many failed confirmations. Try again later.');
    }
    const row = await this.getUser(userId);
    if (!row.totpEnabled) {
      throw forbidden('MFA_NOT_ENROLLED', 'Enable an authenticator app before performing this action.');
    }
    const passwordOk = await verifyPassword(row.passwordHash, input.password);
    const codeOk = passwordOk && (await this.consumeTotpCode(row, input.totpCode));
    if (!passwordOk || !codeOk) {
      this.stepUpLimiter.recordFailure(key);
      throw forbidden('STEP_UP_FAILED', 'Password or authenticator code is incorrect.');
    }
    this.stepUpLimiter.reset(key);
  }

  async disableTotp(
    user: AuthUser,
    input: { password: string; totpCode: string },
    ctx: RequestContext,
  ): Promise<PublicUser> {
    await this.verifyStepUp(user.id, input);
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ totpEnabled: false, totpSecretEnc: null, totpLastUsedStep: null })
        .where(eq(users.id, user.id));
      await this.deps.sessions.revokeAllForUser(tx, user.id, user.sessionId);
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'user', action: 'auth.totp_disabled', entityType: 'user', entityId: user.id },
        ctx,
      );
    });
    return toPublicUser(await this.getUser(user.id));
  }

  /* ───────────── NDPR account deletion (DEC-015) ───────────── */

  /** Why this account cannot be deleted right now. Empty = eligible. */
  async deletionBlockers(user: UserRow): Promise<string[]> {
    const blockers: string[] = [];
    const nowDate = new Date(this.now());

    if (user.roles.includes('admin')) blockers.push('ADMIN_ACCOUNT');

    const validTickets = await this.db
      .select({ id: tickets.id })
      .from(tickets)
      .innerJoin(events, eq(events.id, tickets.eventId))
      .where(
        and(
          eq(tickets.userId, user.id),
          eq(tickets.status, 'issued'),
          gt(events.endAt, nowDate),
          inArray(events.status, ['approved', 'published', 'suspended']),
        ),
      )
      .limit(1);
    if (validTickets.length > 0) blockers.push('VALID_TICKETS_FOR_UPCOMING_EVENT');

    const openRefunds = await this.db
      .select({ id: refunds.id })
      .from(refunds)
      .where(and(eq(refunds.userId, user.id), inArray(refunds.status, ['requested', 'approved', 'processing'])))
      .limit(1);
    if (openRefunds.length > 0) blockers.push('UNRESOLVED_REFUND');

    const openCases = await this.db
      .select({ id: supportCases.id })
      .from(supportCases)
      .where(and(eq(supportCases.userId, user.id), inArray(supportCases.status, ['open', 'investigating'])))
      .limit(1);
    if (openCases.length > 0) blockers.push('UNRESOLVED_DISPUTE');

    if (user.roles.includes('organizer')) {
      const liveEvents = await this.db
        .select({ id: events.id })
        .from(events)
        .where(
          and(
            eq(events.organizerId, user.id),
            inArray(events.status, ['pending_review', 'changes_requested', 'approved', 'published', 'suspended']),
          ),
        )
        .limit(1);
      if (liveEvents.length > 0) blockers.push('ORGANIZER_HAS_ACTIVE_EVENTS');

      const openPayouts = await this.db
        .select({ id: payouts.id })
        .from(payouts)
        .where(and(eq(payouts.organizerId, user.id), inArray(payouts.status, ['pending', 'eligible', 'processing'])))
        .limit(1);
      if (openPayouts.length > 0) blockers.push('ORGANIZER_HAS_PENDING_PAYOUTS');
    }
    return blockers;
  }

  /**
   * Irreversible pseudonymisation. The row is kept (orders, tickets and ledger entries reference it for
   * the statutory retention period) but every personal field is erased and all sessions/OTPs are removed.
   */
  async deleteAccount(user: AuthUser, password: string, ctx: RequestContext): Promise<void> {
    const row = await this.getUser(user.id);
    await this.requirePassword(row, password);

    const blockers = await this.deletionBlockers(row);
    if (blockers.length > 0) {
      throw conflict(
        'ACCOUNT_DELETION_BLOCKED',
        'This account cannot be deleted yet. Resolve the items listed, or contact support.',
        { reasons: blockers },
      );
    }

    const originalEmail = row.email;
    const nowDate = new Date(this.now());
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          name: 'Deleted User',
          email: `deleted_user_${row.id}@deleted.invalid`,
          phone: null,
          // Not a valid hash: nothing can ever verify against it.
          passwordHash: `!anonymized:${randomBytes(16).toString('hex')}`,
          roles: ['customer'],
          adminPermissions: [],
          totpEnabled: false,
          totpSecretEnc: null,
          totpLastUsedStep: null,
          organizerStatus: 'none',
          emailVerifiedAt: null,
          anonymizedAt: nowDate,
        })
        .where(eq(users.id, row.id));
      await this.deps.sessions.revokeAllForUser(tx, row.id);
      await tx.delete(otpTokens).where(eq(otpTokens.userId, row.id));
      // KYC identity data goes; bank/legal fields stay only where payouts already reference them.
      await tx
        .update(organizerApplications)
        .set({ ninEnc: null, dob: null, phone: '' })
        .where(eq(organizerApplications.userId, row.id));
      await recordAudit(
        tx,
        {
          actorId: row.id,
          actorLabel: 'user',
          action: 'account.anonymized',
          entityType: 'user',
          entityId: row.id,
          justification: 'User-requested account deletion (NDPR, DEC-015)',
        },
        ctx,
      );
    });
    await this.sendQuietly(accountDeletedEmail(originalEmail));
  }
}
