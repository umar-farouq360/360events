import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  adminEventActionSchema,
  cancellationSchema,
  createEventSchema,
  EVENT_CATEGORIES,
  EVENT_CITIES,
  EVENT_STATUSES,
  reviewChangeRequestSchema,
  reviewEventSchema,
  rescheduleRequestSchema,
  updateEventDraftSchema,
  type EventChangeRequest,
  type EventItem,
} from '@360events/shared';
import { idParamSchema, typed } from '../../lib/http-schemas';
import { pageResponseSchema, paginationSchema } from '../../lib/pagination';
import { ctxOf, currentUser } from '../../lib/request';
import type { EventsService } from './events.service';

const eventDto = typed<EventItem>();
const requestDto = typed<EventChangeRequest>();
const mediaSchema = z.object({ contentType: z.string().min(1).max(100), sizeBytes: z.number().int().positive() });

export function eventsRoutes(service: EventsService) {
  return async (instance: FastifyInstance): Promise<void> => {
    const app = instance.withTypeProvider<ZodTypeProvider>();
    const organizer = [instance.requireAuth];
    const reviewer = [instance.requirePermission('events:approve')];
    const reviewerWithStepUp = [instance.requirePermission('events:approve'), instance.requireStepUp];

    /* ─── public discovery ─── */
    app.get(
      '/events',
      {
        schema: {
          tags: ['events'],
          querystring: paginationSchema.extend({ q: z.string().max(100).optional(), category: z.enum(EVENT_CATEGORIES).optional(), city: z.enum(EVENT_CITIES).optional() }),
          response: { 200: pageResponseSchema(eventDto) },
        },
      },
      async (request) => service.listPublic(request.query),
    );

    app.get(
      '/events/:id',
      { schema: { tags: ['events'], params: idParamSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.getPublic(request.params.id) }),
    );

    /* ─── organizer ─── */
    app.post('/organizer/media/upload-url', { preHandler: organizer, schema: { tags: ['organizer'], body: mediaSchema } }, async (request) =>
      service.uploadUrl(currentUser(request), request.body),
    );

    app.post(
      '/organizer/events',
      { preHandler: organizer, schema: { tags: ['organizer'], body: createEventSchema, response: { 201: z.object({ event: eventDto }) } } },
      async (request, reply) => reply.status(201).send({ event: await service.create(currentUser(request), request.body, ctxOf(request)) }),
    );

    app.get(
      '/organizer/events',
      { preHandler: organizer, schema: { tags: ['organizer'], querystring: z.object({ status: z.enum(EVENT_STATUSES).optional() }), response: { 200: z.object({ events: z.array(eventDto) }) } } },
      async (request) => ({ events: await service.listMine(currentUser(request), request.query.status) }),
    );

    app.get(
      '/organizer/events/:id',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, response: { 200: typed<{ event: EventItem; changeRequests: EventChangeRequest[] }>() } } },
      async (request) => service.getMine(currentUser(request), request.params.id),
    );

    app.patch(
      '/organizer/events/:id',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, body: updateEventDraftSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.update(currentUser(request), request.params.id, request.body, ctxOf(request)) }),
    );

    app.post(
      '/organizer/events/:id/submit',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.submitForReview(currentUser(request), request.params.id, ctxOf(request)) }),
    );

    app.post(
      '/organizer/events/:id/publish',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.publish(currentUser(request), request.params.id, ctxOf(request)) }),
    );

    app.post(
      '/organizer/events/:id/cancel',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, body: cancellationSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.cancelWithoutSales(currentUser(request), request.params.id, request.body.reason, ctxOf(request)) }),
    );

    app.post(
      '/organizer/events/:id/cancellation-request',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, body: cancellationSchema, response: { 201: z.object({ request: requestDto }) } } },
      async (request, reply) =>
        reply.status(201).send({ request: await service.requestCancellation(currentUser(request), request.params.id, request.body.reason, ctxOf(request)) }),
    );

    app.post(
      '/organizer/events/:id/reschedule-request',
      { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema, body: rescheduleRequestSchema, response: { 201: z.object({ request: requestDto }) } } },
      async (request, reply) =>
        reply.status(201).send({ request: await service.requestReschedule(currentUser(request), request.params.id, request.body, ctxOf(request)) }),
    );

    /* ─── admin ─── */
    app.get(
      '/admin/events',
      {
        preHandler: reviewer,
        schema: { tags: ['admin'], querystring: paginationSchema.extend({ status: z.enum(EVENT_STATUSES).optional(), q: z.string().max(100).optional() }), response: { 200: pageResponseSchema(eventDto) } },
      },
      async (request) => service.adminList(request.query),
    );

    app.get(
      '/admin/events/:id',
      { preHandler: reviewer, schema: { tags: ['admin'], params: idParamSchema, response: { 200: typed<{ event: EventItem; changeRequests: EventChangeRequest[] }>() } } },
      async (request) => service.adminGet(request.params.id),
    );

    app.post(
      '/admin/events/:id/review',
      { preHandler: reviewer, schema: { tags: ['admin'], params: idParamSchema, body: reviewEventSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.adminReview(currentUser(request), request.params.id, request.body, ctxOf(request)) }),
    );

    app.post(
      '/admin/events/:id/suspend',
      { preHandler: reviewerWithStepUp, schema: { tags: ['admin'], params: idParamSchema, body: adminEventActionSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.suspend(currentUser(request), request.params.id, request.body.reason, ctxOf(request)) }),
    );

    app.post(
      '/admin/events/:id/reinstate',
      { preHandler: reviewerWithStepUp, schema: { tags: ['admin'], params: idParamSchema, body: adminEventActionSchema, response: { 200: z.object({ event: eventDto }) } } },
      async (request) => ({ event: await service.reinstate(currentUser(request), request.params.id, request.body.reason, ctxOf(request)) }),
    );

    app.get(
      '/admin/change-requests',
      {
        preHandler: reviewer,
        schema: { tags: ['admin'], querystring: paginationSchema.extend({ status: z.enum(['pending', 'approved', 'rejected']).optional() }), response: { 200: pageResponseSchema(requestDto) } },
      },
      async (request) => service.adminListChangeRequests(request.query),
    );

    app.post(
      '/admin/events/:id/reschedules/:requestId/review',
      {
        preHandler: reviewer,
        schema: { tags: ['admin'], params: z.object({ id: z.string(), requestId: z.string() }), body: reviewChangeRequestSchema, response: { 200: z.object({ request: requestDto }) } },
      },
      async (request) => ({ request: await service.reviewReschedule(currentUser(request), request.params.id, request.params.requestId, request.body, ctxOf(request)) }),
    );
  };
}
