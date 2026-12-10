import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import type { AppConfig } from '../../config';
import type { Database } from '../../db/client';
import { sessions, users } from '../../db/schema';
import { hmacSha256Hex, randomToken } from '../../lib/crypto';
import type { DbExecutor, RequestContext } from '../../lib/audit';
import type { AuthUser } from './types';

export class SessionService {
  constructor(
    private readonly db: Database,
    private readonly config: AppConfig,
    private readonly now: () => number,
  ) {}

  private hashToken(token: string): string {
    return hmacSha256Hex(this.config.keys.hmac, `session:${token}`);
  }

  /** A fresh random token per login (no fixation). Only its HMAC is stored. */
  async create(userId: string, ctx: RequestContext): Promise<{ token: string; expiresAt: Date }> {
    const token = randomToken(32);
    const expiresAt = new Date(this.now() + this.config.session.ttlMs);
    await this.db.insert(sessions).values({
      userId,
      tokenHash: this.hashToken(token),
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
      expiresAt,
    });
    return { token, expiresAt };
  }

  async resolve(token: string): Promise<AuthUser | null> {
    const [row] = await this.db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, this.hashToken(token)),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date(this.now())),
        ),
      )
      .limit(1);
    if (row === undefined || row.user.anonymizedAt !== null) return null;
    return {
      id: row.user.id,
      name: row.user.name,
      email: row.user.email,
      roles: row.user.roles,
      adminPermissions: row.user.adminPermissions,
      emailVerified: row.user.emailVerifiedAt !== null,
      totpEnabled: row.user.totpEnabled,
      organizerStatus: row.user.organizerStatus,
      sessionId: row.session.id,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date(this.now()) })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }

  /** Signs a user out everywhere, optionally keeping the session that made the change. */
  async revokeAllForUser(executor: DbExecutor, userId: string, exceptSessionId?: string): Promise<void> {
    await executor
      .update(sessions)
      .set({ revokedAt: new Date(this.now()) })
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          exceptSessionId === undefined ? undefined : ne(sessions.id, exceptSessionId),
        ),
      );
  }
}
