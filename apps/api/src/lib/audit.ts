import type { AdminPermission } from '@360events/shared';
import type { Database } from '../db/client';
import { auditLogs } from '../db/schema';

/** Either the root database or a transaction handle, so audit rows commit with the change they describe. */
export type DbExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export interface RequestContext {
  ip: string;
  userAgent: string | null;
}

export interface AuditEntry {
  actorId: string | null;
  /** Human-readable actor ("user", "admin", "system:worker"). Never put an email or token here. */
  actorLabel: string;
  permission?: AdminPermission;
  action: string;
  entityType: string;
  entityId: string;
  previousState?: Record<string, unknown>;
  newState?: Record<string, unknown>;
  justification?: string;
}

/** audit_logs is append-only (trigger-enforced). Never pass passwords, tokens or raw secrets in the states. */
export async function recordAudit(executor: DbExecutor, entry: AuditEntry, ctx: RequestContext): Promise<void> {
  await executor.insert(auditLogs).values({
    actorId: entry.actorId,
    actorLabel: entry.actorLabel,
    permission: entry.permission ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    previousState: entry.previousState ?? null,
    newState: entry.newState ?? null,
    justification: entry.justification ?? '',
    ipAddress: ctx.ip,
    userAgent: ctx.userAgent,
  });
}
