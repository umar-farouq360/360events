import { and, count, desc, eq } from 'drizzle-orm';
import type { CreateSupportCaseInput, SupportCase, SupportCaseStatus } from '@360events/shared';
import { events, orders, supportCases, users } from '../../db/schema';
import { recordAudit, type RequestContext } from '../../lib/audit';
import { notFound } from '../../lib/errors';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';

type CaseRow = typeof supportCases.$inferSelect;

export class SupportService {
  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  private toDto(row: CaseRow, userEmail: string): SupportCase {
    return {
      id: row.id,
      userId: row.userId,
      userEmail,
      ...(row.orderId === null ? {} : { orderId: row.orderId }),
      ...(row.eventId === null ? {} : { eventId: row.eventId }),
      subject: row.subject,
      message: row.message,
      status: row.status,
      ...(row.adminNote === null ? {} : { adminNote: row.adminNote }),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** DEC-018: customers raise disputes here; there is no self-service refund. */
  async create(user: AuthUser, input: CreateSupportCaseInput): Promise<SupportCase> {
    let eventId = input.eventId ?? null;
    if (input.orderId !== undefined) {
      const [order] = await this.db.select().from(orders).where(and(eq(orders.id, input.orderId), eq(orders.userId, user.id))).limit(1);
      if (order === undefined) throw notFound('Order not found.');
      eventId = order.eventId;
    } else if (eventId !== null) {
      const [event] = await this.db.select({ id: events.id }).from(events).where(eq(events.id, eventId)).limit(1);
      if (event === undefined) throw notFound('Event not found.');
    }
    const [row] = await this.db
      .insert(supportCases)
      .values({ userId: user.id, orderId: input.orderId ?? null, eventId, subject: input.subject, message: input.message })
      .returning();
    if (row === undefined) throw new Error('support case insert failed');
    await this.deps.notifier.notify(user.email, { subject: `We received your request: ${input.subject}`, paragraphs: ['Thanks for contacting 360Events. Our support team will look into it and reply by email.'] }, `support-created:${row.id}`);
    return this.toDto(row, user.email);
  }

  async listMine(user: AuthUser): Promise<SupportCase[]> {
    const rows = await this.db.select().from(supportCases).where(eq(supportCases.userId, user.id)).orderBy(desc(supportCases.createdAt));
    return rows.map((row) => this.toDto(row, user.email));
  }

  async adminList(filter: { status?: SupportCaseStatus | undefined; page: number; pageSize: number }): Promise<Page<SupportCase>> {
    const where = filter.status === undefined ? undefined : eq(supportCases.status, filter.status);
    const [rows, totals] = await Promise.all([
      this.db
        .select({ row: supportCases, email: users.email })
        .from(supportCases)
        .innerJoin(users, eq(users.id, supportCases.userId))
        .where(where)
        .orderBy(desc(supportCases.createdAt))
        .limit(filter.pageSize)
        .offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(supportCases).where(where),
    ]);
    return pageOf(rows.map((r) => this.toDto(r.row, r.email)), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  async adminUpdate(admin: AuthUser, id: string, input: { status: SupportCaseStatus; adminNote: string }, ctx: RequestContext): Promise<SupportCase> {
    const result = await this.db.transaction(async (tx) => {
      const [current] = await tx.select({ row: supportCases, email: users.email }).from(supportCases).innerJoin(users, eq(users.id, supportCases.userId)).where(eq(supportCases.id, id)).limit(1).for('update');
      if (current === undefined) throw notFound('Support case not found.');
      const [updated] = await tx
        .update(supportCases)
        .set({ status: input.status, adminNote: input.adminNote === '' ? current.row.adminNote : input.adminNote, updatedAt: new Date(this.deps.now()) })
        .where(eq(supportCases.id, id))
        .returning();
      if (updated === undefined) throw new Error('support case update failed');
      await recordAudit(tx, { actorId: admin.id, actorLabel: 'admin', permission: 'users:manage', action: 'support_case.updated', entityType: 'support_case', entityId: id, previousState: { status: current.row.status }, newState: { status: input.status }, justification: input.adminNote }, ctx);
      return { row: updated, email: current.email };
    });
    if (input.status === 'resolved' || input.status === 'closed') {
      await this.deps.notifier.notify(
        result.email,
        { subject: `Update on your request: ${result.row.subject}`, paragraphs: [`Your request is now ${input.status}.`, ...(input.adminNote === '' ? [] : [`Note from our team: ${input.adminNote}`])] },
        `support-${input.status}:${id}`,
      );
    }
    return this.toDto(result.row, result.email);
  }
}
