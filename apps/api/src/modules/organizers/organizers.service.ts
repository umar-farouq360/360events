import { createHash } from 'node:crypto';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import {
  assertTransition,
  ORGANIZER_APPLICATION_TRANSITIONS,
  type AdminPermission,
  type OrganizerApplication,
  type OrganizerApplicationInput,
  type OrganizerApplicationStatus,
  type OrganizerAccountType,
} from '@360events/shared';
import { organizerApplications, users } from '../../db/schema';
import { recordAudit, type RequestContext } from '../../lib/audit';
import { AfterCommit } from '../../lib/after-commit';
import { decryptSecret, encryptSecret } from '../../lib/crypto';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { advisoryLock } from '../../lib/locks';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';

type ApplicationRow = typeof organizerApplications.$inferSelect;

const OPEN_STATUSES: OrganizerApplicationStatus[] = ['draft', 'submitted', 'under_review', 'additional_information_required'];

const BUSINESS_NOISE = new Set([
  'LTD', 'LIMITED', 'NIG', 'NIGERIA', 'NIGERIAN', 'ENTERPRISES', 'ENTERPRISE', 'VENTURES', 'CO', 'COMPANY', 'INC', 'PLC', 'THE', 'AND', 'GLOBAL', 'SERVICES', 'RC', 'BN',
]);

function nameTokens(name: string, stripBusinessNoise: boolean): string[] {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token !== '' && !(stripBusinessNoise && BUSINESS_NOISE.has(token)));
}

/**
 * Does the bank's resolved account name belong to the applicant? Order-insensitive and tolerant of a
 * middle name on either side. Individuals need at least two matching name parts.
 */
export function accountNameMatches(applicantName: string, resolvedName: string, accountType: OrganizerAccountType): boolean {
  const business = accountType === 'business';
  const a = nameTokens(applicantName, business);
  const b = nameTokens(resolvedName, business);
  if (a.length === 0 || b.length === 0) return false;
  const [small, large] = a.length <= b.length ? [a, b] : [b, a];
  if (!business && small.length < 2) return false;
  const pool = new Set(large);
  return small.every((token) => pool.has(token));
}

export function documentRefOf(key: string): string {
  return `doc_${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}

export function maskNin(nin: string): string {
  return `${'*'.repeat(Math.max(nin.length - 4, 0))}${nin.slice(-4)}`;
}

export class OrganizersService {
  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  toDto(row: ApplicationRow): OrganizerApplication {
    const nin =
      row.ninEnc === null
        ? undefined
        : maskNin(decryptSecret(row.ninEnc, this.deps.config.keys.encryption, `nin:${row.userId}`));
    return {
      id: row.id,
      userId: row.userId,
      accountType: row.accountType,
      legalName: row.legalName,
      ...(row.businessName === null ? {} : { businessName: row.businessName }),
      phone: row.phone,
      ...(row.dob === null ? {} : { dob: row.dob }),
      ...(nin === undefined ? {} : { nin }),
      ...(row.cacNumber === null ? {} : { cacNumber: row.cacNumber }),
      ...(row.tin === null ? {} : { tin: row.tin }),
      bankCode: row.bankCode,
      bankName: row.bankName,
      accountNumber: row.accountNumber,
      resolvedAccountName: row.resolvedAccountName,
      nubanVerified: row.nubanVerified,
      ...(row.documentKey === null ? {} : { documentRef: documentRefOf(row.documentKey) }),
      status: row.status,
      ...(row.reviewNote === null ? {} : { reviewNote: row.reviewNote }),
      ...(row.reviewedBy === null ? {} : { reviewedBy: row.reviewedBy }),
      ...(row.reviewedAt === null ? {} : { reviewedAt: row.reviewedAt.toISOString() }),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /* ───────────── applicant tools ───────────── */

  listBanks() {
    return this.deps.providers.payments.listBanks();
  }

  resolveNuban(input: { bankCode: string; accountNumber: string }) {
    return this.deps.providers.payments.resolveAccount(input);
  }

  kycUploadUrl(user: AuthUser, input: { contentType: string; sizeBytes: number }) {
    return this.deps.providers.storage.createKycUploadUrl({ userId: user.id, ...input });
  }

  async getMyApplication(userId: string): Promise<OrganizerApplication | null> {
    const [row] = await this.db
      .select()
      .from(organizerApplications)
      .where(eq(organizerApplications.userId, userId))
      .orderBy(desc(organizerApplications.createdAt))
      .limit(1);
    return row === undefined ? null : this.toDto(row);
  }

  /** Verifies the bank account server-side (the client's claim is never trusted) and builds the row values. */
  private async buildApplicationValues(user: AuthUser, input: OrganizerApplicationInput) {
    if (input.documentKey !== undefined && !input.documentKey.startsWith(`kyc/${user.id}/`)) {
      throw badRequest('INVALID_DOCUMENT', 'That document was not uploaded by your account.');
    }
    const banks = await this.deps.providers.payments.listBanks();
    const bank = banks.find((b) => b.code === input.bankCode);
    if (bank === undefined) throw badRequest('UNKNOWN_BANK', 'We do not recognise that bank.');

    const resolved = await this.deps.providers.payments.resolveAccount({
      bankCode: input.bankCode,
      accountNumber: input.accountNumber,
    });
    const claimedName = input.accountType === 'business' ? input.businessName : input.legalName;
    if (!accountNameMatches(claimedName, resolved.accountName, input.accountType)) {
      throw new AppError(
        'NUBAN_NAME_MISMATCH',
        'The bank account name does not match the name on your application.',
        422,
        { resolvedAccountName: resolved.accountName },
      );
    }

    return {
      accountType: input.accountType,
      legalName: input.legalName,
      businessName: input.accountType === 'business' ? input.businessName : null,
      phone: input.phone,
      dob: input.accountType === 'individual' ? input.dob : null,
      ninEnc:
        input.accountType === 'individual'
          ? encryptSecret(input.nin, this.deps.config.keys.encryption, `nin:${user.id}`)
          : null,
      cacNumber: input.accountType === 'business' ? input.cacNumber : null,
      tin: input.accountType === 'business' ? input.tin : null,
      bankCode: input.bankCode,
      bankName: bank.name,
      accountNumber: input.accountNumber,
      resolvedAccountName: resolved.accountName,
      nubanVerified: true,
      documentKey: input.documentKey ?? null,
    };
  }

  async submitApplication(user: AuthUser, input: OrganizerApplicationInput, ctx: RequestContext): Promise<OrganizerApplication> {
    if (!user.emailVerified) throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your email before applying.');
    if (user.organizerStatus !== 'none') throw conflict('ALREADY_ORGANIZER', 'Your account already has organizer access.');
    const values = await this.buildApplicationValues(user, input);

    const row = await this.db.transaction(async (tx) => {
      await advisoryLock(tx, `org-app:${user.id}`);
      const open = await tx
        .select({ id: organizerApplications.id })
        .from(organizerApplications)
        .where(and(eq(organizerApplications.userId, user.id), inArray(organizerApplications.status, OPEN_STATUSES)))
        .limit(1);
      if (open.length > 0) throw conflict('APPLICATION_ALREADY_OPEN', 'You already have an application in progress.');
      const [created] = await tx
        .insert(organizerApplications)
        .values({ userId: user.id, status: 'submitted', ...values })
        .returning();
      if (created === undefined) throw new Error('application insert failed');
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'user', action: 'organizer_application.submitted', entityType: 'organizer_application', entityId: created.id },
        ctx,
      );
      return created;
    });

    await this.deps.notifier.notify(
      user.email,
      { subject: 'We received your organizer application', paragraphs: ['Thanks for applying to sell tickets on 360Events. Our team will review your details and email you the decision.'] },
      `org-app-submitted:${row.id}`,
    );
    return this.toDto(row);
  }

  /** After "additional information required": update the same application and send it back to review. */
  async resubmitApplication(user: AuthUser, input: OrganizerApplicationInput, ctx: RequestContext): Promise<OrganizerApplication> {
    const values = await this.buildApplicationValues(user, input);
    const row = await this.db.transaction(async (tx) => {
      await advisoryLock(tx, `org-app:${user.id}`);
      const [current] = await tx
        .select()
        .from(organizerApplications)
        .where(and(eq(organizerApplications.userId, user.id), eq(organizerApplications.status, 'additional_information_required')))
        .orderBy(desc(organizerApplications.createdAt))
        .limit(1)
        .for('update');
      if (current === undefined) throw conflict('NO_APPLICATION_AWAITING_INFO', 'There is no application waiting for more information.');
      assertTransition('organizer_application', ORGANIZER_APPLICATION_TRANSITIONS, current.status, 'under_review');
      const [updated] = await tx
        .update(organizerApplications)
        .set({ ...values, status: 'under_review', updatedAt: new Date(this.deps.now()) })
        .where(eq(organizerApplications.id, current.id))
        .returning();
      if (updated === undefined) throw new Error('application update failed');
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'user', action: 'organizer_application.resubmitted', entityType: 'organizer_application', entityId: current.id },
        ctx,
      );
      return updated;
    });
    return this.toDto(row);
  }

  async withdrawApplication(user: AuthUser, ctx: RequestContext): Promise<OrganizerApplication> {
    const row = await this.db.transaction(async (tx) => {
      await advisoryLock(tx, `org-app:${user.id}`);
      const [current] = await tx
        .select()
        .from(organizerApplications)
        .where(and(eq(organizerApplications.userId, user.id), inArray(organizerApplications.status, OPEN_STATUSES)))
        .orderBy(desc(organizerApplications.createdAt))
        .limit(1)
        .for('update');
      if (current === undefined) throw notFound('You have no open application.');
      if (current.status !== 'draft' && current.status !== 'submitted') {
        throw conflict('CANNOT_WITHDRAW', 'An application that is already under review cannot be withdrawn.');
      }
      assertTransition('organizer_application', ORGANIZER_APPLICATION_TRANSITIONS, current.status, 'withdrawn');
      const [updated] = await tx
        .update(organizerApplications)
        .set({ status: 'withdrawn', updatedAt: new Date(this.deps.now()) })
        .where(eq(organizerApplications.id, current.id))
        .returning();
      if (updated === undefined) throw new Error('application update failed');
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'user', action: 'organizer_application.withdrawn', entityType: 'organizer_application', entityId: current.id },
        ctx,
      );
      return updated;
    });
    return this.toDto(row);
  }

  /* ───────────── admin ───────────── */

  async adminList(filter: { status?: OrganizerApplicationStatus | undefined; page: number; pageSize: number }): Promise<Page<OrganizerApplication>> {
    const where = filter.status === undefined ? undefined : eq(organizerApplications.status, filter.status);
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(organizerApplications)
        .where(where)
        .orderBy(desc(organizerApplications.createdAt))
        .limit(filter.pageSize)
        .offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(organizerApplications).where(where),
    ]);
    return pageOf(rows.map((row) => this.toDto(row)), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  /** Opening a KYC document is itself an auditable act (§6.3): it is logged with who, when and from where. */
  async adminGet(admin: AuthUser, id: string, ctx: RequestContext): Promise<{ application: OrganizerApplication; documentUrl?: string }> {
    const [row] = await this.db.select().from(organizerApplications).where(eq(organizerApplications.id, id)).limit(1);
    if (row === undefined) throw notFound('Application not found.');
    let documentUrl: string | undefined;
    if (row.documentKey !== null) {
      documentUrl = (await this.deps.providers.storage.createKycDownloadUrl(row.documentKey, { ttlSeconds: 120 })).url;
      await recordAudit(
        this.db,
        { actorId: admin.id, actorLabel: 'admin', permission: 'users:manage', action: 'kyc.document_accessed', entityType: 'organizer_application', entityId: row.id },
        ctx,
      );
    }
    return { application: this.toDto(row), ...(documentUrl === undefined ? {} : { documentUrl }) };
  }

  async adminReview(
    admin: AuthUser,
    id: string,
    input: { decision: 'approved' | 'rejected' | 'additional_information_required'; note: string },
    ctx: RequestContext,
  ): Promise<OrganizerApplication> {
    const after = new AfterCommit();
    const row = await this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(organizerApplications).where(eq(organizerApplications.id, id)).limit(1).for('update');
      if (current === undefined) throw notFound('Application not found.');
      if (current.userId === admin.id) throw forbidden('CONFLICT_OF_INTEREST', 'You cannot review your own application.');
      if (input.decision === 'approved' && !current.nubanVerified) {
        throw conflict('NUBAN_NOT_VERIFIED', 'The bank account has not been verified.');
      }

      let status = current.status;
      if (status === 'submitted') {
        assertTransition('organizer_application', ORGANIZER_APPLICATION_TRANSITIONS, status, 'under_review');
        status = 'under_review';
      }
      try {
        assertTransition('organizer_application', ORGANIZER_APPLICATION_TRANSITIONS, status, input.decision);
      } catch {
        throw conflict('INVALID_STATE', `An application that is ${current.status} cannot be ${input.decision.replaceAll('_', ' ')}.`);
      }

      const now = new Date(this.deps.now());
      const [updated] = await tx
        .update(organizerApplications)
        .set({ status: input.decision, reviewNote: input.note === '' ? null : input.note, reviewedBy: admin.id, reviewedAt: now, updatedAt: now })
        .where(eq(organizerApplications.id, id))
        .returning();
      if (updated === undefined) throw new Error('application update failed');

      const [applicant] = await tx.select().from(users).where(eq(users.id, current.userId)).limit(1).for('update');
      if (applicant === undefined) throw new Error('applicant missing');
      if (input.decision === 'approved') {
        await tx
          .update(users)
          .set({ roles: applicant.roles.includes('organizer') ? applicant.roles : [...applicant.roles, 'organizer'], organizerStatus: 'active' })
          .where(eq(users.id, applicant.id));
      }
      await recordAudit(
        tx,
        {
          actorId: admin.id,
          actorLabel: 'admin',
          permission: 'users:manage' satisfies AdminPermission,
          action: `organizer_application.${input.decision}`,
          entityType: 'organizer_application',
          entityId: id,
          previousState: { status: current.status },
          newState: { status: input.decision },
          justification: input.note,
        },
        ctx,
      );
      const subject = { approved: 'Your organizer application was approved', rejected: 'Your organizer application was not approved', additional_information_required: 'We need more information for your organizer application' }[input.decision];
      const lead = { approved: 'You can now create events and sell tickets on 360Events.', rejected: 'Unfortunately we could not approve your application.', additional_information_required: 'Please update your application with the details below.' }[input.decision];
      after.add(() =>
        this.deps.notifier.notify(
          applicant.email,
          { subject, paragraphs: input.note === '' ? [lead] : [lead, `Reviewer note: ${input.note}`] },
          `org-app-decision:${id}:${input.decision}`,
        ),
      );
      return updated;
    });
    await after.run(this.deps.logger);
    return this.toDto(row);
  }

  /** §6.4: stops new events and new ticket sales, but never blocks refunds, payouts owed, or support. */
  async setOrganizerSuspension(admin: AuthUser, userId: string, suspend: boolean, reason: string, ctx: RequestContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [target] = await tx.select().from(users).where(eq(users.id, userId)).limit(1).for('update');
      if (target === undefined || !target.roles.includes('organizer')) throw notFound('Organizer not found.');
      const from = suspend ? 'active' : 'suspended';
      if (target.organizerStatus !== from) {
        throw conflict('INVALID_STATE', suspend ? 'That organizer is not active.' : 'That organizer is not suspended.');
      }
      await tx.update(users).set({ organizerStatus: suspend ? 'suspended' : 'active' }).where(eq(users.id, userId));
      await recordAudit(
        tx,
        {
          actorId: admin.id,
          actorLabel: 'admin',
          permission: 'users:manage',
          action: suspend ? 'organizer.suspended' : 'organizer.reinstated',
          entityType: 'user',
          entityId: userId,
          previousState: { organizerStatus: target.organizerStatus },
          newState: { organizerStatus: suspend ? 'suspended' : 'active' },
          justification: reason,
        },
        ctx,
      );
    });
  }
}
