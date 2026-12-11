import { and, count, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { AuditLogEntry, FeeConfig, LedgerEntry, SettlementConfig } from '@360events/shared';
import { auditLogs, events, feeConfigs, ledgerEntries, payouts, paymentAttempts, refunds, settlementConfigs } from '../../db/schema';
import { recordAudit, type RequestContext } from '../../lib/audit';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import { currentFeeConfig, currentSettlementConfig } from '../policy/policy.service';
import type { CancellationService } from '../finance/cancellation.service';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface SlaAlert {
  code: string;
  severity: 'warning' | 'critical';
  entityType: string;
  entityId: string;
  message: string;
  since: string;
}

const feeDto = (row: typeof feeConfigs.$inferSelect): FeeConfig => ({ id: row.id, percentageBasisPoints: row.percentageBasisPoints, fixedKobo: row.fixedKobo, updatedBy: row.updatedBy, effectiveFrom: row.effectiveFrom.toISOString() });
const settlementDto = (row: typeof settlementConfigs.$inferSelect): SettlementConfig => ({
  id: row.id,
  daysBeforeEvent: row.daysBeforeEvent,
  preEventCapPercent: row.preEventCapPercent,
  postEventReserveHours: row.postEventReserveHours,
  minimumPayoutKobo: row.minimumPayoutKobo,
  updatedBy: row.updatedBy,
  effectiveFrom: row.effectiveFrom.toISOString(),
});

export class AdminService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly cancellation: CancellationService,
  ) {}

  private get db() {
    return this.deps.db;
  }

  /* ───────────── policy configuration (append-only versions) ───────────── */

  async feeConfigs(): Promise<{ current: FeeConfig; history: FeeConfig[] }> {
    const current = await currentFeeConfig(this.db, new Date(this.deps.now()));
    const history = await this.db.select().from(feeConfigs).orderBy(desc(feeConfigs.effectiveFrom), desc(feeConfigs.id)).limit(50);
    return { current: feeDto(current), history: history.map(feeDto) };
  }

  /** A new row takes effect now. Existing orders keep the fee snapshot they were priced with (§10.4). */
  async setFeeConfig(admin: AuthUser, input: { percentageBasisPoints: number; fixedKobo: number }, ctx: RequestContext): Promise<FeeConfig> {
    return this.db.transaction(async (tx) => {
      const previous = await currentFeeConfig(tx, new Date(this.deps.now())).catch(() => undefined);
      const [row] = await tx
        .insert(feeConfigs)
        .values({ percentageBasisPoints: input.percentageBasisPoints, fixedKobo: input.fixedKobo, updatedBy: admin.id, effectiveFrom: new Date(this.deps.now()) })
        .returning();
      if (row === undefined) throw new Error('fee insert failed');
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'config:fees:write', action: 'config.fee_updated', entityType: 'fee_config', entityId: row.id, ...(previous === undefined ? {} : { previousState: { percentageBasisPoints: previous.percentageBasisPoints, fixedKobo: previous.fixedKobo } }), newState: { percentageBasisPoints: input.percentageBasisPoints, fixedKobo: input.fixedKobo } },
        ctx,
      );
      return feeDto(row);
    });
  }

  async settlementConfigs(): Promise<{ current: SettlementConfig; history: SettlementConfig[] }> {
    const current = await currentSettlementConfig(this.db, new Date(this.deps.now()));
    const history = await this.db.select().from(settlementConfigs).orderBy(desc(settlementConfigs.effectiveFrom), desc(settlementConfigs.id)).limit(50);
    return { current: settlementDto(current), history: history.map(settlementDto) };
  }

  async setSettlementConfig(
    admin: AuthUser,
    input: { daysBeforeEvent: number; preEventCapPercent: number; postEventReserveHours: number; minimumPayoutKobo: number },
    ctx: RequestContext,
  ): Promise<SettlementConfig> {
    return this.db.transaction(async (tx) => {
      const previous = await currentSettlementConfig(tx, new Date(this.deps.now())).catch(() => undefined);
      const [row] = await tx.insert(settlementConfigs).values({ ...input, updatedBy: admin.id, effectiveFrom: new Date(this.deps.now()) }).returning();
      if (row === undefined) throw new Error('settlement insert failed');
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'config:fees:write', action: 'config.settlement_updated', entityType: 'settlement_config', entityId: row.id, ...(previous === undefined ? {} : { previousState: { ...settlementDto(previous) } }), newState: { ...input } },
        ctx,
      );
      return settlementDto(row);
    });
  }

  /* ───────────── read-only views ───────────── */

  async auditLogs(filter: { entityType?: string | undefined; entityId?: string | undefined; actorId?: string | undefined; action?: string | undefined; page: number; pageSize: number }): Promise<Page<AuditLogEntry>> {
    const where = and(
      filter.entityType === undefined ? undefined : eq(auditLogs.entityType, filter.entityType),
      filter.entityId === undefined ? undefined : eq(auditLogs.entityId, filter.entityId),
      filter.actorId === undefined ? undefined : eq(auditLogs.actorId, filter.actorId),
      filter.action === undefined ? undefined : eq(auditLogs.action, filter.action),
    );
    const [rows, totals] = await Promise.all([
      this.db.select().from(auditLogs).where(where).orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(auditLogs).where(where),
    ]);
    const items: AuditLogEntry[] = rows.map((row) => ({
      id: row.id,
      actorId: row.actorId ?? 'system',
      actorLabel: row.actorLabel,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      ...(row.previousState === null ? {} : { previousState: JSON.stringify(row.previousState) }),
      ...(row.newState === null ? {} : { newState: JSON.stringify(row.newState) }),
      justification: row.justification,
      ipAddress: row.ipAddress ?? '',
      createdAt: row.createdAt.toISOString(),
    }));
    return pageOf(items, totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  async ledger(filter: { eventId?: string | undefined; orderId?: string | undefined; page: number; pageSize: number }): Promise<Page<LedgerEntry>> {
    const where = and(filter.eventId === undefined ? undefined : eq(ledgerEntries.eventId, filter.eventId), filter.orderId === undefined ? undefined : eq(ledgerEntries.orderId, filter.orderId));
    const [rows, totals] = await Promise.all([
      this.db.select().from(ledgerEntries).where(where).orderBy(desc(ledgerEntries.createdAt), desc(ledgerEntries.id)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(ledgerEntries).where(where),
    ]);
    const items: LedgerEntry[] = rows.map((row) => ({
      id: row.id,
      journalGroupId: row.journalGroupId,
      ...(row.eventId === null ? {} : { eventId: row.eventId }),
      ...(row.orderId === null ? {} : { orderId: row.orderId }),
      ...(row.refundId === null ? {} : { refundId: row.refundId }),
      ...(row.payoutId === null ? {} : { payoutId: row.payoutId }),
      account: row.account,
      debitKobo: row.debitKobo,
      creditKobo: row.creditKobo,
      description: row.description,
      createdAt: row.createdAt.toISOString(),
    }));
    return pageOf(items, totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  /**
   * §17/§22 operational alerts, computed live from the database so they can never be stale or forgotten.
   * The sla-monitor job emails the same list to finance admins.
   */
  async alerts(): Promise<SlaAlert[]> {
    const now = this.deps.now();
    const alerts: SlaAlert[] = [];
    const push = (alert: Omit<SlaAlert, 'since'> & { since: Date }) => alerts.push({ ...alert, since: alert.since.toISOString() });

    const stalledRefunds = await this.db.select().from(refunds).where(and(inArray(refunds.status, ['approved', 'processing', 'failed']), lt(refunds.createdAt, new Date(now - 72 * HOUR))));
    for (const r of stalledRefunds) push({ code: 'REFUND_STALLED', severity: 'critical', entityType: 'refund', entityId: r.id, message: `Refund is still ${r.status} after 72 hours.`, since: r.createdAt });

    const unsubmitted = await this.db.select().from(refunds).where(and(eq(refunds.status, 'approved'), lt(refunds.createdAt, new Date(now - 24 * HOUR)), sql`${refunds.createdAt} >= ${new Date(now - 72 * HOUR)}`));
    for (const r of unsubmitted) push({ code: 'REFUND_NOT_SUBMITTED', severity: 'warning', entityType: 'refund', entityId: r.id, message: 'Approved refund has not been submitted to the payment provider for 24 hours.', since: r.createdAt });

    const longSuspended = await this.db.select().from(events).where(eq(events.status, 'suspended'));
    for (const e of longSuspended) {
      if (e.suspendedAt !== null && now - e.suspendedAt.getTime() > 14 * DAY) push({ code: 'EVENT_SUSPENDED_LONG', severity: 'warning', entityType: 'event', entityId: e.id, message: 'Event has been suspended for more than 14 days.', since: e.suspendedAt });
      if (e.startAt.getTime() - now < 48 * HOUR && e.startAt.getTime() > now) push({ code: 'EVENT_SUSPENDED_NEAR_START', severity: 'critical', entityType: 'event', entityId: e.id, message: 'A suspended event starts within 48 hours.', since: e.suspendedAt ?? e.updatedAt });
    }

    const failedPayouts = await this.db.select().from(payouts).where(eq(payouts.status, 'failed'));
    for (const p of failedPayouts) push({ code: 'PAYOUT_FAILED', severity: 'critical', entityType: 'payout', entityId: p.id, message: `Payout failed: ${p.holdReason ?? 'unknown reason'}. Review and retry.`, since: p.createdAt });
    const stuckPayouts = await this.db.select().from(payouts).where(and(eq(payouts.status, 'processing'), lt(payouts.approvedAt, new Date(now - HOUR))));
    for (const p of stuckPayouts) push({ code: 'PAYOUT_STUCK', severity: 'warning', entityType: 'payout', entityId: p.id, message: 'Payout has been processing for over an hour.', since: p.approvedAt ?? p.createdAt });

    const unresolved = await this.db.select().from(paymentAttempts).where(and(eq(paymentAttempts.status, 'pending_verification'), lt(paymentAttempts.createdAt, new Date(now - HOUR))));
    for (const a of unresolved) push({ code: 'PAYMENT_UNRESOLVED', severity: 'critical', entityType: 'payment_attempt', entityId: a.id, message: `Payment needs review: ${a.gatewayResponse ?? 'status unknown'}.`, since: a.createdAt });

    for (const eventId of await this.cancellation.eventsWithOutstandingRefunds()) {
      push({ code: 'CANCELLATION_REFUNDS_INCOMPLETE', severity: 'critical', entityType: 'event', entityId: eventId, message: 'A cancelled event still has paid orders without a refund.', since: new Date(now) });
    }
    return alerts;
  }
}
