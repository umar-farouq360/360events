import { randomBytes } from 'node:crypto';
import { and, asc, count, desc, eq, gt, ilike, inArray, or, sql } from 'drizzle-orm';
import {
  assertTransition,
  EVENT_TRANSITIONS,
  type CreateEventInput,
  type EventCategory,
  type EventChangeRequest,
  type EventCity,
  type EventItem,
  type EventStatus,
  type RescheduleRequestInput,
  type UpdateEventDraftInput,
} from '@360events/shared';
import { eventChangeRequests, events, orders, ticketTiers, users } from '../../db/schema';
import { recordAudit, type DbExecutor, type RequestContext } from '../../lib/audit';
import { AfterCommit } from '../../lib/after-commit';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { isUniqueViolation } from '../../lib/pg-errors';
import { offsetOf, pageOf, type Page } from '../../lib/pagination';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import { changeRequestToDto, eventToDto, formatEventTime, slugify } from './events.mapper';

type EventRow = typeof events.$inferSelect;
type TierInput = CreateEventInput['tiers'][number];

const PUBLIC_STATUSES: EventStatus[] = ['published', 'suspended', 'cancelled', 'completed'];
const LOW_RISK_FIELDS = new Set(['description', 'faq', 'coverImage']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 3_600_000;

export interface PublicEventFilter {
  q?: string | undefined;
  category?: EventCategory | undefined;
  city?: EventCity | undefined;
  page: number;
  pageSize: number;
}

export interface AdminEventFilter {
  status?: EventStatus | undefined;
  q?: string | undefined;
  page: number;
  pageSize: number;
}

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);

export class EventsService {
  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  /* ───────────── loading helpers ───────────── */

  private async hydrate(rows: EventRow[]): Promise<EventItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [tiers, owners] = await Promise.all([
      this.db.select().from(ticketTiers).where(inArray(ticketTiers.eventId, ids)),
      this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, rows.map((r) => r.organizerId))),
    ]);
    const nameOf = new Map(owners.map((o) => [o.id, o.name]));
    return rows.map((row) =>
      eventToDto(row, nameOf.get(row.organizerId) ?? 'Organizer', tiers.filter((t) => t.eventId === row.id)),
    );
  }

  private async hydrateOne(row: EventRow): Promise<EventItem> {
    const [dto] = await this.hydrate([row]);
    if (dto === undefined) throw new Error('hydrate returned nothing');
    return dto;
  }

  private async loadOwned(user: AuthUser, eventId: string, executor: DbExecutor = this.db, lock = false): Promise<EventRow> {
    const query = executor.select().from(events).where(eq(events.id, eventId)).limit(1);
    const [row] = lock ? await query.for('update') : await query;
    // Same answer for "does not exist" and "belongs to someone else": no probing other organizers' events.
    if (row === undefined || row.organizerId !== user.id) throw notFound('Event not found.');
    return row;
  }

  private assertOrganizer(user: AuthUser): void {
    if (!user.roles.includes('organizer')) throw forbidden('NOT_AN_ORGANIZER', 'Organizer access is required.');
  }

  /** Suspended organizers can still read their data and pay out obligations, but cannot create or sell (§6.4). */
  private assertActiveOrganizer(user: AuthUser): void {
    this.assertOrganizer(user);
    if (user.organizerStatus !== 'active') {
      throw forbidden('ORGANIZER_SUSPENDED', 'Your organizer account is suspended. Contact support.');
    }
  }

  private validateTiers(tiers: readonly TierInput[], startAt: Date, endAt: Date): void {
    if (startAt.getTime() <= this.deps.now()) throw badRequest('EVENT_IN_PAST', 'The event must start in the future.');
    const names = new Set<string>();
    for (const tier of tiers) {
      const key = tier.name.trim().toLowerCase();
      if (names.has(key)) throw badRequest('DUPLICATE_TIER_NAME', `Two ticket types are both called "${tier.name}".`);
      names.add(key);
      if (Date.parse(tier.salesEndAt) > endAt.getTime()) {
        throw badRequest('INVALID_TIER_WINDOW', `Sales for "${tier.name}" cannot continue after the event ends.`);
      }
      if (Date.parse(tier.salesStartAt) >= endAt.getTime()) {
        throw badRequest('INVALID_TIER_WINDOW', `Sales for "${tier.name}" must open before the event ends.`);
      }
    }
  }

  private validateCoverImage(user: AuthUser, coverImage: string | undefined): void {
    if (coverImage === undefined) return;
    const r2 = this.deps.config.r2;
    const allowedPrefix = r2 === null ? null : `${r2.mediaPublicUrl}/events/${user.id}/`;
    if (allowedPrefix !== null ? !coverImage.startsWith(allowedPrefix) : !/^https:\/\//.test(coverImage)) {
      throw badRequest('INVALID_COVER_IMAGE', 'Upload the cover image through the media upload endpoint.');
    }
  }

  private tierRows(eventId: string, tiers: readonly TierInput[]) {
    return tiers.map((tier) => ({
      eventId,
      name: tier.name,
      description: tier.description,
      priceKobo: tier.priceKobo,
      capacity: tier.capacity,
      maxPerOrder: tier.maxPerOrder,
      salesStartAt: new Date(tier.salesStartAt),
      salesEndAt: new Date(tier.salesEndAt),
    }));
  }

  /* ───────────── public discovery ───────────── */

  async listPublic(filter: PublicEventFilter): Promise<Page<EventItem>> {
    const conditions = [
      inArray(events.status, ['published', 'suspended']),
      gt(events.endAt, new Date(this.deps.now())),
      filter.category === undefined ? undefined : eq(events.category, filter.category),
      filter.city === undefined ? undefined : eq(events.city, filter.city),
      filter.q === undefined || filter.q.trim() === ''
        ? undefined
        : or(ilike(events.title, `%${escapeLike(filter.q.trim())}%`), ilike(events.venue, `%${escapeLike(filter.q.trim())}%`)),
    ];
    const where = and(...conditions);
    const [rows, totals] = await Promise.all([
      this.db.select().from(events).where(where).orderBy(asc(events.startAt)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(events).where(where),
    ]);
    return pageOf(await this.hydrate(rows), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  /** Unpublished events are indistinguishable from missing ones: invariant 1 (nothing unapproved is public). */
  async getPublic(idOrSlug: string): Promise<EventItem> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(UUID.test(idOrSlug) ? eq(events.id, idOrSlug) : eq(events.slug, idOrSlug), inArray(events.status, PUBLIC_STATUSES)))
      .limit(1);
    if (row === undefined) throw notFound('Event not found.');
    return this.hydrateOne(row);
  }

  /* ───────────── organizer: create / read / edit ───────────── */

  async create(user: AuthUser, input: CreateEventInput, ctx: RequestContext): Promise<EventItem> {
    this.assertActiveOrganizer(user);
    const startAt = new Date(input.startAt);
    const endAt = new Date(input.endAt);
    this.validateTiers(input.tiers, startAt, endAt);
    this.validateCoverImage(user, input.coverImage);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const slug = `${slugify(input.title)}-${randomBytes(3).toString('hex')}`;
      try {
        const row = await this.db.transaction(async (tx) => {
          const [created] = await tx
            .insert(events)
            .values({
              organizerId: user.id,
              title: input.title,
              slug,
              description: input.description,
              faq: input.faq,
              category: input.category,
              city: input.city,
              venue: input.venue,
              timezone: input.timezone,
              startAt,
              endAt,
              coverImageUrl: input.coverImage ?? null,
            })
            .returning();
          if (created === undefined) throw new Error('event insert failed');
          await tx.insert(ticketTiers).values(this.tierRows(created.id, input.tiers));
          await recordAudit(tx, { actorId: user.id, actorLabel: 'organizer', action: 'event.created', entityType: 'event', entityId: created.id }, ctx);
          return created;
        });
        return this.hydrateOne(row);
      } catch (error: unknown) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new AppError('SLUG_GENERATION_FAILED', 'Could not generate a unique event address. Try again.', 500);
  }

  async listMine(user: AuthUser, status?: EventStatus): Promise<EventItem[]> {
    this.assertOrganizer(user);
    const rows = await this.db
      .select()
      .from(events)
      .where(and(eq(events.organizerId, user.id), status === undefined ? undefined : eq(events.status, status)))
      .orderBy(desc(events.createdAt));
    return this.hydrate(rows);
  }

  async getMine(user: AuthUser, eventId: string): Promise<{ event: EventItem; changeRequests: EventChangeRequest[] }> {
    this.assertOrganizer(user);
    const row = await this.loadOwned(user, eventId);
    const requests = await this.db.select().from(eventChangeRequests).where(eq(eventChangeRequests.eventId, eventId)).orderBy(desc(eventChangeRequests.createdAt));
    return { event: await this.hydrateOne(row), changeRequests: requests.map(changeRequestToDto) };
  }

  /**
   * Draft / changes-requested events are fully editable (no sales can exist yet). Once approved, only
   * low-risk text and media may change directly (DEC-012); dates, venue and tickets need a review.
   */
  async update(user: AuthUser, eventId: string, input: UpdateEventDraftInput, ctx: RequestContext): Promise<EventItem> {
    this.assertActiveOrganizer(user);
    this.validateCoverImage(user, input.coverImage);

    const row = await this.db.transaction(async (tx) => {
      const current = await this.loadOwned(user, eventId, tx, true);
      const fullyEditable = current.status === 'draft' || current.status === 'changes_requested';
      const lowRiskOnly = current.status === 'approved' || current.status === 'published';
      if (!fullyEditable && !lowRiskOnly) {
        throw conflict('EVENT_LOCKED', `An event that is ${current.status.replaceAll('_', ' ')} cannot be edited.`);
      }
      const provided = Object.entries(input).filter(([, value]) => value !== undefined).map(([key]) => key);
      if (provided.length === 0) throw badRequest('NOTHING_TO_UPDATE', 'No changes were provided.');
      if (lowRiskOnly) {
        const risky = provided.filter((key) => !LOW_RISK_FIELDS.has(key));
        if (risky.length > 0) {
          throw conflict('REQUIRES_REVIEW', 'Date, venue and ticket changes need a reschedule request. You can still edit the description, FAQ and cover image.', { fields: risky });
        }
      }

      const startAt = input.startAt === undefined ? current.startAt : new Date(input.startAt);
      const endAt = input.endAt === undefined ? current.endAt : new Date(input.endAt);
      if (endAt <= startAt) throw badRequest('INVALID_DATES', 'The event must end after it starts.');
      if (fullyEditable && (input.startAt !== undefined || input.endAt !== undefined || input.tiers !== undefined)) {
        const tierInputs = input.tiers;
        if (tierInputs !== undefined) this.validateTiers(tierInputs, startAt, endAt);
        else if (startAt.getTime() <= this.deps.now()) throw badRequest('EVENT_IN_PAST', 'The event must start in the future.');
      }

      const [updated] = await tx
        .update(events)
        .set({
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.faq === undefined ? {} : { faq: input.faq }),
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.city === undefined ? {} : { city: input.city }),
          ...(input.venue === undefined ? {} : { venue: input.venue }),
          ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
          startAt,
          endAt,
          ...(input.coverImage === undefined ? {} : { coverImageUrl: input.coverImage }),
          updatedAt: new Date(this.deps.now()),
        })
        .where(eq(events.id, eventId))
        .returning();
      if (updated === undefined) throw new Error('event update failed');
      if (fullyEditable && input.tiers !== undefined) {
        await tx.delete(ticketTiers).where(eq(ticketTiers.eventId, eventId));
        await tx.insert(ticketTiers).values(this.tierRows(eventId, input.tiers));
      }
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'organizer', action: 'event.updated', entityType: 'event', entityId: eventId, newState: { fields: provided } },
        ctx,
      );
      return updated;
    });
    return this.hydrateOne(row);
  }

  async uploadUrl(user: AuthUser, input: { contentType: string; sizeBytes: number }) {
    this.assertActiveOrganizer(user);
    return this.deps.providers.storage.createEventMediaUploadUrl({ organizerId: user.id, ...input });
  }

  /* ───────────── organizer: lifecycle ───────────── */

  private async organizerTransition(
    user: AuthUser,
    eventId: string,
    to: EventStatus,
    action: string,
    ctx: RequestContext,
    beforeCommit?: (tx: DbExecutor, event: EventRow) => Promise<void>,
  ): Promise<EventItem> {
    this.assertActiveOrganizer(user);
    const row = await this.db.transaction(async (tx) => {
      const current = await this.loadOwned(user, eventId, tx, true);
      try {
        assertTransition('event', EVENT_TRANSITIONS, current.status, to);
      } catch {
        throw conflict('INVALID_STATE', `An event that is ${current.status.replaceAll('_', ' ')} cannot move to ${to.replaceAll('_', ' ')}.`);
      }
      if (beforeCommit !== undefined) await beforeCommit(tx, current);
      const [updated] = await tx
        .update(events)
        .set({ status: to, updatedAt: new Date(this.deps.now()), ...(to === 'pending_review' ? { reviewNote: null } : {}) })
        .where(eq(events.id, eventId))
        .returning();
      if (updated === undefined) throw new Error('event update failed');
      await recordAudit(
        tx,
        { actorId: user.id, actorLabel: 'organizer', action, entityType: 'event', entityId: eventId, previousState: { status: current.status }, newState: { status: to } },
        ctx,
      );
      return updated;
    });
    return this.hydrateOne(row);
  }

  /** §7.1: required fields are validated before an event can enter review. */
  async submitForReview(user: AuthUser, eventId: string, ctx: RequestContext): Promise<EventItem> {
    return this.organizerTransition(user, eventId, 'pending_review', 'event.submitted', ctx, async (tx, event) => {
      const tiers = await tx.select().from(ticketTiers).where(eq(ticketTiers.eventId, event.id));
      const problems: string[] = [];
      if (tiers.length === 0) problems.push('Add at least one ticket type.');
      if (event.startAt.getTime() <= this.deps.now()) problems.push('The event must start in the future.');
      if (event.description.trim().length < 10) problems.push('Add a description.');
      if (problems.length > 0) throw new AppError('EVENT_INCOMPLETE', 'The event is not ready for review.', 422, { problems });
    });
  }

  /** §7.2: approval and publication are separate; only an approved event can be published. */
  publish(user: AuthUser, eventId: string, ctx: RequestContext): Promise<EventItem> {
    return this.organizerTransition(user, eventId, 'published', 'event.published', ctx, async (_tx, event) => {
      if (event.endAt.getTime() <= this.deps.now()) throw badRequest('EVENT_IN_PAST', 'This event has already ended.');
    });
  }

  /** DEC-021: an organizer may cancel on their own only while nothing has been sold or reserved. */
  cancelWithoutSales(user: AuthUser, eventId: string, reason: string, ctx: RequestContext): Promise<EventItem> {
    return this.organizerTransition(user, eventId, 'cancelled', 'event.cancelled_no_sales', ctx, async (tx, event) => {
      const [sums] = await tx
        .select({ taken: sql<string>`coalesce(sum(${ticketTiers.soldCount} + ${ticketTiers.reservedCount}), 0)` })
        .from(ticketTiers)
        .where(eq(ticketTiers.eventId, event.id));
      if (Number(sums?.taken ?? 0) > 0) {
        throw conflict('HAS_SALES', 'Tickets have been sold, so you need to submit a cancellation request for admin approval.');
      }
      await tx.update(events).set({ reviewNote: reason }).where(eq(events.id, event.id));
    });
  }

  private async submitChangeRequest(
    user: AuthUser,
    eventId: string,
    type: 'reschedule' | 'cancellation',
    values: Partial<typeof eventChangeRequests.$inferInsert> & { reason: string },
    ctx: RequestContext,
  ): Promise<EventChangeRequest> {
    this.assertActiveOrganizer(user);
    return this.db.transaction(async (tx) => {
      const event = await this.loadOwned(user, eventId, tx, true);
      if (event.status !== 'approved' && event.status !== 'published') {
        throw conflict('INVALID_STATE', `A ${type} request is not possible while the event is ${event.status.replaceAll('_', ' ')}.`);
      }
      const pending = await tx
        .select({ id: eventChangeRequests.id })
        .from(eventChangeRequests)
        .where(and(eq(eventChangeRequests.eventId, eventId), eq(eventChangeRequests.type, type), eq(eventChangeRequests.status, 'pending')))
        .limit(1);
      if (pending.length > 0) throw conflict('REQUEST_ALREADY_PENDING', `There is already a pending ${type} request for this event.`);
      const [created] = await tx
        .insert(eventChangeRequests)
        .values({ eventId, organizerId: user.id, type, ...values })
        .returning();
      if (created === undefined) throw new Error('change request insert failed');
      await recordAudit(tx, { actorId: user.id, actorLabel: 'organizer', action: `event.${type}_requested`, entityType: 'event', entityId: eventId, justification: values.reason }, ctx);
      return changeRequestToDto(created);
    });
  }

  requestCancellation(user: AuthUser, eventId: string, reason: string, ctx: RequestContext): Promise<EventChangeRequest> {
    return this.submitChangeRequest(user, eventId, 'cancellation', { reason }, ctx);
  }

  requestReschedule(user: AuthUser, eventId: string, input: RescheduleRequestInput, ctx: RequestContext): Promise<EventChangeRequest> {
    if (Date.parse(input.proposedStartAt) <= this.deps.now()) throw badRequest('EVENT_IN_PAST', 'The new date must be in the future.');
    return this.submitChangeRequest(
      user,
      eventId,
      'reschedule',
      {
        reason: input.reason,
        proposedStartAt: new Date(input.proposedStartAt),
        proposedEndAt: new Date(input.proposedEndAt),
        proposedVenue: input.proposedVenue ?? null,
        proposedCity: input.proposedCity ?? null,
      },
      ctx,
    );
  }

  /* ───────────── admin ───────────── */

  async adminList(filter: AdminEventFilter): Promise<Page<EventItem>> {
    const where = and(
      filter.status === undefined ? undefined : eq(events.status, filter.status),
      filter.q === undefined || filter.q.trim() === '' ? undefined : ilike(events.title, `%${escapeLike(filter.q.trim())}%`),
    );
    const [rows, totals] = await Promise.all([
      this.db.select().from(events).where(where).orderBy(desc(events.createdAt)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(events).where(where),
    ]);
    return pageOf(await this.hydrate(rows), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  async adminGet(eventId: string): Promise<{ event: EventItem; changeRequests: EventChangeRequest[] }> {
    const [row] = await this.db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (row === undefined) throw notFound('Event not found.');
    const requests = await this.db.select().from(eventChangeRequests).where(eq(eventChangeRequests.eventId, eventId)).orderBy(desc(eventChangeRequests.createdAt));
    return { event: await this.hydrateOne(row), changeRequests: requests.map(changeRequestToDto) };
  }

  async adminListChangeRequests(filter: { status?: 'pending' | 'approved' | 'rejected' | undefined; page: number; pageSize: number }): Promise<Page<EventChangeRequest>> {
    const where = filter.status === undefined ? undefined : eq(eventChangeRequests.status, filter.status);
    const [rows, totals] = await Promise.all([
      this.db.select().from(eventChangeRequests).where(where).orderBy(desc(eventChangeRequests.createdAt)).limit(filter.pageSize).offset(offsetOf(filter.page, filter.pageSize)),
      this.db.select({ total: count() }).from(eventChangeRequests).where(where),
    ]);
    return pageOf(rows.map(changeRequestToDto), totals[0]?.total ?? 0, filter.page, filter.pageSize);
  }

  private async notifyOrganizer(organizerId: string, subject: string, paragraphs: string[], key: string): Promise<void> {
    const [organizer] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, organizerId)).limit(1);
    if (organizer !== undefined) await this.deps.notifier.notify(organizer.email, { subject, paragraphs }, key);
  }

  /** Approve / request changes / reject. A note is mandatory unless approving (enforced by the schema). */
  async adminReview(admin: AuthUser, eventId: string, input: { decision: 'approved' | 'changes_requested' | 'rejected'; note: string }, ctx: RequestContext): Promise<EventItem> {
    const after = new AfterCommit();
    const row = await this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1).for('update');
      if (current === undefined) throw notFound('Event not found.');
      if (current.organizerId === admin.id) throw forbidden('CONFLICT_OF_INTEREST', 'You cannot review your own event.');
      try {
        assertTransition('event', EVENT_TRANSITIONS, current.status, input.decision);
      } catch {
        throw conflict('INVALID_STATE', `Only events pending review can be reviewed (this one is ${current.status.replaceAll('_', ' ')}).`);
      }
      const [updated] = await tx
        .update(events)
        .set({ status: input.decision, reviewNote: input.note === '' ? null : input.note, updatedAt: new Date(this.deps.now()) })
        .where(eq(events.id, eventId))
        .returning();
      if (updated === undefined) throw new Error('event update failed');
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'events:approve', action: `event.${input.decision}`, entityType: 'event', entityId: eventId, previousState: { status: current.status }, newState: { status: input.decision }, justification: input.note },
        ctx,
      );
      const lead = { approved: `"${current.title}" was approved. You can publish it whenever you are ready.`, changes_requested: `Changes are needed before "${current.title}" can be approved.`, rejected: `"${current.title}" was not approved.` }[input.decision];
      after.add(() =>
        this.notifyOrganizer(current.organizerId, `Event review: ${input.decision.replaceAll('_', ' ')}`, input.note === '' ? [lead] : [lead, `Reviewer note: ${input.note}`], `event-review:${eventId}:${input.decision}:${current.updatedAt.getTime()}`),
      );
      return updated;
    });
    await after.run(this.deps.logger);
    return this.hydrateOne(row);
  }

  /** §7.3: immediate stop to NEW checkouts; existing tickets and in-flight payments are untouched. */
  async suspend(admin: AuthUser, eventId: string, reason: string, ctx: RequestContext): Promise<EventItem> {
    return this.adminSwitch(admin, eventId, 'suspended', reason, ctx);
  }

  async reinstate(admin: AuthUser, eventId: string, reason: string, ctx: RequestContext): Promise<EventItem> {
    return this.adminSwitch(admin, eventId, 'published', reason, ctx);
  }

  private async adminSwitch(admin: AuthUser, eventId: string, to: 'suspended' | 'published', reason: string, ctx: RequestContext): Promise<EventItem> {
    const after = new AfterCommit();
    const suspending = to === 'suspended';
    const row = await this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1).for('update');
      if (current === undefined) throw notFound('Event not found.');
      if ((suspending && current.status !== 'published') || (!suspending && current.status !== 'suspended')) {
        throw conflict('INVALID_STATE', suspending ? 'Only a published event can be suspended.' : 'Only a suspended event can be reinstated.');
      }
      const now = new Date(this.deps.now());
      const [updated] = await tx
        .update(events)
        .set({
          status: to,
          suspensionReason: suspending ? reason : null,
          suspendedAt: suspending ? now : null,
          updatedAt: now,
        })
        .where(eq(events.id, eventId))
        .returning();
      if (updated === undefined) throw new Error('event update failed');
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'events:approve', action: suspending ? 'event.suspended' : 'event.reinstated', entityType: 'event', entityId: eventId, previousState: { status: current.status }, newState: { status: to }, justification: reason },
        ctx,
      );
      after.add(() =>
        this.notifyOrganizer(
          current.organizerId,
          suspending ? `Ticket sales paused for "${current.title}"` : `Ticket sales resumed for "${current.title}"`,
          suspending ? ['An administrator suspended new ticket sales for this event.', `Reason: ${reason}`, 'Existing tickets stay valid. Contact support to resolve this.'] : ['Ticket sales for this event are open again.'],
          `event-${to}:${eventId}:${now.getTime()}`,
        ),
      );
      return updated;
    });
    await after.run(this.deps.logger);
    return this.hydrateOne(row);
  }

  /**
   * Approves or rejects a reschedule request. Approval moves the event, opens the DEC-005 refund window
   * (7 days, or until 48 h before the new start, whichever is earlier) and tells every ticket holder.
   */
  async reviewReschedule(admin: AuthUser, eventId: string, requestId: string, input: { approve: boolean; note: string }, ctx: RequestContext): Promise<EventChangeRequest> {
    const after = new AfterCommit();
    const result = await this.db.transaction(async (tx) => {
      const [event] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1).for('update');
      if (event === undefined) throw notFound('Event not found.');
      const [request] = await tx
        .select()
        .from(eventChangeRequests)
        .where(and(eq(eventChangeRequests.id, requestId), eq(eventChangeRequests.eventId, eventId), eq(eventChangeRequests.type, 'reschedule')))
        .limit(1)
        .for('update');
      if (request === undefined) throw notFound('Reschedule request not found.');
      if (request.status !== 'pending') throw conflict('INVALID_STATE', 'This request has already been decided.');
      if (event.status !== 'approved' && event.status !== 'published') {
        throw conflict('INVALID_STATE', `An event that is ${event.status.replaceAll('_', ' ')} cannot be rescheduled.`);
      }

      const now = new Date(this.deps.now());
      const decided = input.approve ? 'approved' : 'rejected';
      const [updatedRequest] = await tx
        .update(eventChangeRequests)
        .set({ status: decided, reviewedBy: admin.id, reviewedAt: now })
        .where(eq(eventChangeRequests.id, requestId))
        .returning();
      if (updatedRequest === undefined) throw new Error('request update failed');

      if (input.approve) {
        if (request.proposedStartAt === null || request.proposedEndAt === null) throw new Error('reschedule request has no proposed dates');
        const refundDeadline = new Date(Math.max(now.getTime(), Math.min(now.getTime() + 7 * DAY_MS, request.proposedStartAt.getTime() - 2 * DAY_MS)));
        await tx
          .update(events)
          .set({
            startAt: request.proposedStartAt,
            endAt: request.proposedEndAt,
            ...(request.proposedVenue === null ? {} : { venue: request.proposedVenue }),
            ...(request.proposedCity === null ? {} : { city: request.proposedCity }),
            rescheduledAt: now,
            rescheduleRefundDeadline: refundDeadline,
            updatedAt: now,
          })
          .where(eq(events.id, eventId));

        const holders = await tx
          .selectDistinct({ userId: orders.userId, email: users.email })
          .from(orders)
          .innerJoin(users, eq(users.id, orders.userId))
          .where(and(eq(orders.eventId, eventId), inArray(orders.status, ['confirmed', 'completed'])));
        const when = formatEventTime(request.proposedStartAt, event.timezone);
        for (const holder of holders) {
          after.add(() =>
            this.deps.notifier.notify(
              holder.email,
              {
                subject: `"${event.title}" has been rescheduled`,
                paragraphs: [
                  `${event.title} now starts ${when}${request.proposedVenue === null ? '' : ` at ${request.proposedVenue}`}.`,
                  `Your tickets stay valid for the new date. If you cannot attend you can request a refund of the ticket price until ${formatEventTime(refundDeadline, event.timezone)}. The platform fee is not refunded.`,
                ],
              },
              `resched:${requestId}:${holder.userId}`,
            ),
          );
        }
      }
      await recordAudit(
        tx,
        { actorId: admin.id, actorLabel: 'admin', permission: 'events:approve', action: `event.reschedule_${decided}`, entityType: 'event', entityId: eventId, previousState: { startAt: event.startAt.toISOString(), venue: event.venue }, newState: { decision: decided }, justification: input.note },
        ctx,
      );
      after.add(() =>
        this.notifyOrganizer(event.organizerId, `Reschedule request ${decided}`, [`Your reschedule request for "${event.title}" was ${decided}.`, ...(input.note === '' ? [] : [`Note: ${input.note}`])], `resched-decision:${requestId}`),
      );
      return changeRequestToDto(updatedRequest);
    });
    await after.run(this.deps.logger);
    return result;
  }

  /** Admin declines an organizer's cancellation request: the event carries on. */
  async rejectCancellation(admin: AuthUser, eventId: string, requestId: string, note: string, ctx: RequestContext): Promise<EventChangeRequest> {
    const after = new AfterCommit();
    const result = await this.db.transaction(async (tx) => {
      const [request] = await tx
        .select()
        .from(eventChangeRequests)
        .where(and(eq(eventChangeRequests.id, requestId), eq(eventChangeRequests.eventId, eventId), eq(eventChangeRequests.type, 'cancellation')))
        .limit(1)
        .for('update');
      if (request === undefined) throw notFound('Cancellation request not found.');
      if (request.status !== 'pending') throw conflict('INVALID_STATE', 'This request has already been decided.');
      const [updated] = await tx
        .update(eventChangeRequests)
        .set({ status: 'rejected', reviewedBy: admin.id, reviewedAt: new Date(this.deps.now()) })
        .where(eq(eventChangeRequests.id, requestId))
        .returning();
      if (updated === undefined) throw new Error('request update failed');
      await recordAudit(tx, { actorId: admin.id, actorLabel: 'admin', permission: 'events:approve', action: 'event.cancellation_rejected', entityType: 'event', entityId: eventId, justification: note }, ctx);
      after.add(() => this.notifyOrganizer(request.organizerId, 'Cancellation request declined', ['Your request to cancel the event was declined.', `Note: ${note}`], `cancel-rejected:${requestId}`));
      return changeRequestToDto(updated);
    });
    await after.run(this.deps.logger);
    return result;
  }

  /**
   * Sweep: events whose end time has passed become `completed` and their confirmed orders `completed`.
   * This is what starts the post-event payout clock. Safe to run repeatedly.
   */
  async completeFinishedEvents(): Promise<number> {
    const nowDate = new Date(this.deps.now());
    const done = await this.db.transaction(async (tx) => {
      const finished = await tx
        .update(events)
        .set({ status: 'completed', updatedAt: nowDate })
        .where(and(eq(events.status, 'published'), sql`${events.endAt} < ${nowDate}`))
        .returning({ id: events.id });
      if (finished.length > 0) {
        await tx
          .update(orders)
          .set({ status: 'completed' })
          .where(and(inArray(orders.eventId, finished.map((e) => e.id)), eq(orders.status, 'confirmed')));
      }
      return finished.length;
    });
    return done;
  }
}
