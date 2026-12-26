import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  adminEventActionSchema,
  payoutHoldSchema,
  placeBalanceHoldSchema,
  releaseBalanceHoldSchema,
  createSupportCaseSchema,
  discretionaryRefundSchema,
  feeConfigSchema,
  PAYOUT_STATUSES,
  REFUND_STATUSES,
  settlementConfigSchema,
  stepUpSchema,
  SUPPORT_CASE_STATUSES,
  updateSupportCaseSchema,
  type AuditLogEntry,
  type FeeConfig,
  type LedgerEntry,
  type PayoutRecord,
  type RefundRecord,
  type SettlementConfig,
  type SupportCase,
} from '@360events/shared';
import { idParamSchema, okSchema, typed } from '../../lib/http-schemas';
import { pageResponseSchema, paginationSchema } from '../../lib/pagination';
import { ctxOf, currentUser } from '../../lib/request';
import type { AdminService, SlaAlert } from '../admin/admin.service';
import type { EventsService } from '../events/events.service';
import type { CancellationResult, CancellationService } from './cancellation.service';
import type { EventFinancials, PayoutsService } from './payouts.service';
import type { RefundsService } from './refunds.service';
import type { SupportService } from '../support/support.service';

interface FinanceServices {
  refunds: RefundsService;
  payouts: PayoutsService;
  cancellation: CancellationService;
  events: EventsService;
  support: SupportService;
  admin: AdminService;
}

const reasonSchema = z.object({ reason: z.string().trim().min(10).max(1000) });
const refundDto = typed<RefundRecord>();
const payoutDto = typed<PayoutRecord>();
const supportDto = typed<SupportCase>();

export function financeRoutes(s: FinanceServices) {
  return async (instance: FastifyInstance): Promise<void> => {
    const app = instance.withTypeProvider<ZodTypeProvider>();
    const authed = [instance.requireAuth];
    const verified = [instance.requireVerifiedEmail];
    const refundAdmin = [instance.requirePermission('finance:refund:process')];
    const payoutAdmin = [instance.requirePermission('finance:payout:approve')];
    const payoutStepUp = [...payoutAdmin, instance.requireStepUp];
    const anyAdmin = [instance.requirePermission()];

    app.addHook('onSend', async (_request, reply) => {
      void reply.header('Cache-Control', 'no-store');
    });

    /* ─── customer ─── */
    app.post('/orders/:id/reschedule-refund', { preHandler: verified, schema: { tags: ['refunds'], params: idParamSchema, response: { 201: z.object({ refund: refundDto }) } } }, async (request, reply) =>
      reply.status(201).send({ refund: await s.refunds.claimRescheduleRefund(currentUser(request), request.params.id) }),
    );
    app.get('/refunds', { preHandler: authed, schema: { tags: ['refunds'], response: { 200: z.object({ refunds: z.array(refundDto) }) } } }, async (request) => ({
      refunds: await s.refunds.listMine(currentUser(request).id),
    }));
    app.post('/support/cases', { preHandler: authed, schema: { tags: ['support'], body: createSupportCaseSchema, response: { 201: z.object({ case: supportDto }) } } }, async (request, reply) =>
      reply.status(201).send({ case: await s.support.create(currentUser(request), request.body) }),
    );
    app.get('/support/cases', { preHandler: authed, schema: { tags: ['support'], response: { 200: z.object({ cases: z.array(supportDto) }) } } }, async (request) => ({
      cases: await s.support.listMine(currentUser(request)),
    }));

    /* ─── organizer ─── */
    app.get('/organizer/payouts', { preHandler: authed, schema: { tags: ['organizer'], response: { 200: z.object({ payouts: z.array(payoutDto) }) } } }, async (request) => ({
      payouts: await s.payouts.listMine(currentUser(request).id),
    }));
    app.get('/organizer/events/:id/finance', { preHandler: authed, schema: { tags: ['organizer'], params: idParamSchema, response: { 200: typed<{ financials: EventFinancials; payouts: PayoutRecord[] }>() } } }, async (request) =>
      s.payouts.eventFinance(currentUser(request), request.params.id),
    );

    /* ─── admin: refunds ─── */
    app.get('/admin/refunds', { preHandler: refundAdmin, schema: { tags: ['admin'], querystring: paginationSchema.extend({ status: z.enum(REFUND_STATUSES).optional() }), response: { 200: pageResponseSchema(refundDto) } } }, async (request) =>
      s.refunds.adminList(request.query),
    );
    app.post(
      '/admin/refunds/discretionary',
      { preHandler: [instance.requirePermission('finance:refund:process'), instance.requireStepUp], schema: { tags: ['admin'], body: discretionaryRefundSchema, response: { 201: z.object({ refund: refundDto }) } } },
      async (request, reply) => reply.status(201).send({ refund: await s.refunds.discretionaryRefund(currentUser(request), request.body, ctxOf(request)) }),
    );

    /* ─── admin: payouts ─── */
    app.get('/admin/payouts', { preHandler: payoutAdmin, schema: { tags: ['admin'], querystring: paginationSchema.extend({ status: z.enum(PAYOUT_STATUSES).optional() }), response: { 200: pageResponseSchema(payoutDto) } } }, async (request) =>
      s.payouts.adminList(request.query),
    );
    app.post(
      '/admin/payouts/:id/approve',
      { preHandler: [instance.requirePermission('finance:payout:approve'), instance.requireStepUp], schema: { tags: ['admin'], params: idParamSchema, body: stepUpSchema, response: { 200: z.object({ payout: payoutDto }) } } },
      async (request) => ({ payout: await s.payouts.approve(currentUser(request), request.params.id, ctxOf(request)) }),
    );
    app.post('/admin/payouts/:id/hold', { preHandler: payoutStepUp, schema: { tags: ['admin'], params: idParamSchema, body: payoutHoldSchema, response: { 200: okSchema } } }, async (request) => {
      await s.payouts.hold(currentUser(request), request.params.id, request.body.reason, ctxOf(request));
      return { ok: true } as const;
    });
    app.post('/admin/payouts/:id/release', { preHandler: payoutStepUp, schema: { tags: ['admin'], params: idParamSchema, body: payoutHoldSchema, response: { 200: okSchema } } }, async (request) => {
      await s.payouts.release(currentUser(request), request.params.id, request.body.reason, ctxOf(request));
      return { ok: true } as const;
    });

    /* ─── admin: balance holds (DEC-009) ─── */
    const holdGuard = [instance.requirePermission('finance:payout:approve'), instance.requireStepUp];
    app.get('/admin/holds', { preHandler: payoutAdmin, schema: { tags: ['admin'] } }, async () => ({ holds: await s.payouts.listHolds() }));
    app.post('/admin/holds', { preHandler: holdGuard, schema: { tags: ['admin'], body: placeBalanceHoldSchema } }, async (request, reply) => {
      const { organizerId, eventId, reason } = request.body;
      const hold = await s.payouts.placeHold(currentUser(request), { ...(organizerId === undefined ? {} : { organizerId }), ...(eventId === undefined ? {} : { eventId }) }, reason, ctxOf(request));
      return reply.status(201).send({ hold });
    });
    app.post('/admin/holds/:id/release', { preHandler: holdGuard, schema: { tags: ['admin'], params: idParamSchema, body: releaseBalanceHoldSchema, response: { 200: okSchema } } }, async (request) => {
      await s.payouts.releaseHold(currentUser(request), request.params.id, request.body.reason, ctxOf(request));
      return { ok: true } as const;
    });

    /* ─── admin: event cancellation ─── */
    const cancelGuard = [instance.requirePermission('events:approve'), instance.requireStepUp];
    app.post('/admin/events/:id/cancel', { preHandler: cancelGuard, schema: { tags: ['admin'], params: idParamSchema, body: adminEventActionSchema, response: { 200: typed<CancellationResult>() } } }, async (request) =>
      s.cancellation.cancelEvent(currentUser(request), request.params.id, request.body.reason, ctxOf(request)),
    );
    app.post(
      '/admin/events/:id/cancellations/:requestId/approve',
      { preHandler: cancelGuard, schema: { tags: ['admin'], params: z.object({ id: z.string(), requestId: z.string() }), body: adminEventActionSchema, response: { 200: typed<CancellationResult>() } } },
      async (request) => s.cancellation.cancelEvent(currentUser(request), request.params.id, request.body.reason, ctxOf(request), request.params.requestId),
    );
    app.post(
      '/admin/events/:id/cancellations/:requestId/reject',
      { preHandler: [instance.requirePermission('events:approve')], schema: { tags: ['admin'], params: z.object({ id: z.string(), requestId: z.string() }), body: z.object({ note: z.string().trim().min(5).max(1000) }), response: { 200: z.object({ request: typed<unknown>() }) } } },
      async (request) => ({ request: await s.events.rejectCancellation(currentUser(request), request.params.id, request.params.requestId, request.body.note, ctxOf(request)) }),
    );

    /* ─── admin: configuration ─── */
    const configAdmin = [instance.requirePermission('config:fees:write')];
    app.get('/admin/config/fees', { preHandler: configAdmin, schema: { tags: ['admin'], response: { 200: typed<{ current: FeeConfig; history: FeeConfig[] }>() } } }, async () => s.admin.feeConfigs());
    app.post(
      '/admin/config/fees',
      { preHandler: [instance.requirePermission('config:fees:write'), instance.requireStepUp], schema: { tags: ['admin'], body: feeConfigSchema, response: { 201: z.object({ config: typed<FeeConfig>() }) } } },
      async (request, reply) => reply.status(201).send({ config: await s.admin.setFeeConfig(currentUser(request), request.body, ctxOf(request)) }),
    );
    app.get('/admin/config/settlement', { preHandler: configAdmin, schema: { tags: ['admin'], response: { 200: typed<{ current: SettlementConfig; history: SettlementConfig[] }>() } } }, async () => s.admin.settlementConfigs());
    app.post(
      '/admin/config/settlement',
      { preHandler: [instance.requirePermission('config:fees:write'), instance.requireStepUp], schema: { tags: ['admin'], body: settlementConfigSchema, response: { 201: z.object({ config: typed<SettlementConfig>() }) } } },
      async (request, reply) => reply.status(201).send({ config: await s.admin.setSettlementConfig(currentUser(request), request.body, ctxOf(request)) }),
    );

    /* ─── admin: support, audit, ledger, alerts ─── */
    app.get('/admin/support-cases', { preHandler: [instance.requirePermission('users:manage')], schema: { tags: ['admin'], querystring: paginationSchema.extend({ status: z.enum(SUPPORT_CASE_STATUSES).optional() }), response: { 200: pageResponseSchema(supportDto) } } }, async (request) =>
      s.support.adminList(request.query),
    );
    app.patch('/admin/support-cases/:id', { preHandler: [instance.requirePermission('users:manage')], schema: { tags: ['admin'], params: idParamSchema, body: updateSupportCaseSchema, response: { 200: z.object({ case: supportDto }) } } }, async (request) => ({
      case: await s.support.adminUpdate(currentUser(request), request.params.id, request.body, ctxOf(request)),
    }));
    app.get(
      '/admin/audit-logs',
      { preHandler: anyAdmin, schema: { tags: ['admin'], querystring: paginationSchema.extend({ entityType: z.string().max(50).optional(), entityId: z.string().max(64).optional(), actorId: z.string().max(64).optional(), action: z.string().max(80).optional() }), response: { 200: pageResponseSchema(typed<AuditLogEntry>()) } } },
      async (request) => s.admin.auditLogs(request.query),
    );
    app.get(
      '/admin/ledger',
      { preHandler: anyAdmin, schema: { tags: ['admin'], querystring: paginationSchema.extend({ eventId: z.string().max(64).optional(), orderId: z.string().max(64).optional() }), response: { 200: pageResponseSchema(typed<LedgerEntry>()) } } },
      async (request) => s.admin.ledger(request.query),
    );
    app.get('/admin/alerts', { preHandler: anyAdmin, schema: { tags: ['admin'], response: { 200: z.object({ alerts: z.array(typed<SlaAlert>()) }) } } }, async () => ({ alerts: await s.admin.alerts() }));
  };
}
