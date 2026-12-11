import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  adminEventActionSchema,
  nubanResolveSchema,
  ORGANIZER_APPLICATION_STATUSES,
  organizerApplicationSchema,
  reviewOrganizerApplicationSchema,
  type OrganizerApplication,
} from '@360events/shared';
import { idParamSchema, okSchema, typed } from '../../lib/http-schemas';
import { pageResponseSchema, paginationSchema } from '../../lib/pagination';
import { ctxOf, currentUser } from '../../lib/request';
import type { OrganizersService } from './organizers.service';

const kycUploadSchema = z.object({
  contentType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
});
const application = typed<OrganizerApplication>();

export function organizersRoutes(service: OrganizersService, limits: { resolveMax: number; windowMs: number }) {
  return async (instance: FastifyInstance): Promise<void> => {
    const app = instance.withTypeProvider<ZodTypeProvider>();

    app.get('/banks', { schema: { tags: ['organizer'], response: { 200: typed<{ banks: { name: string; code: string }[] }>() } } }, async () => ({
      banks: await service.listBanks(),
    }));

    /* ─── applicant ─── */
    app.post(
      '/organizer/nuban/resolve',
      { preHandler: [instance.requireAuth], config: { rateLimit: { max: limits.resolveMax, timeWindow: limits.windowMs } }, schema: { tags: ['organizer'], body: nubanResolveSchema } },
      async (request) => service.resolveNuban(request.body),
    );

    app.post(
      '/organizer/kyc/upload-url',
      { preHandler: [instance.requireAuth], schema: { tags: ['organizer'], body: kycUploadSchema } },
      async (request) => service.kycUploadUrl(currentUser(request), request.body),
    );

    app.get(
      '/organizer/application',
      { preHandler: [instance.requireAuth], schema: { tags: ['organizer'], response: { 200: typed<{ application: OrganizerApplication | null }>() } } },
      async (request) => ({ application: await service.getMyApplication(currentUser(request).id) }),
    );

    app.post(
      '/organizer/application',
      { preHandler: [instance.requireAuth], schema: { tags: ['organizer'], body: organizerApplicationSchema, response: { 201: z.object({ application }) } } },
      async (request, reply) => reply.status(201).send({ application: await service.submitApplication(currentUser(request), request.body, ctxOf(request)) }),
    );

    app.put(
      '/organizer/application',
      { preHandler: [instance.requireAuth], schema: { tags: ['organizer'], body: organizerApplicationSchema, response: { 200: z.object({ application }) } } },
      async (request) => ({ application: await service.resubmitApplication(currentUser(request), request.body, ctxOf(request)) }),
    );

    app.post(
      '/organizer/application/withdraw',
      { preHandler: [instance.requireAuth], schema: { tags: ['organizer'], response: { 200: z.object({ application }) } } },
      async (request) => ({ application: await service.withdrawApplication(currentUser(request), ctxOf(request)) }),
    );

    /* ─── admin ─── */
    const manageUsers = [instance.requirePermission('users:manage')];

    app.get(
      '/admin/organizer-applications',
      {
        preHandler: manageUsers,
        schema: {
          tags: ['admin'],
          querystring: paginationSchema.extend({ status: z.enum(ORGANIZER_APPLICATION_STATUSES).optional() }),
          response: { 200: pageResponseSchema(application) },
        },
      },
      async (request) => service.adminList(request.query),
    );

    app.get(
      '/admin/organizer-applications/:id',
      { preHandler: manageUsers, schema: { tags: ['admin'], params: idParamSchema, response: { 200: typed<{ application: OrganizerApplication; documentUrl?: string }>() } } },
      async (request) => service.adminGet(currentUser(request), request.params.id, ctxOf(request)),
    );

    app.post(
      '/admin/organizer-applications/:id/review',
      { preHandler: manageUsers, schema: { tags: ['admin'], params: idParamSchema, body: reviewOrganizerApplicationSchema, response: { 200: z.object({ application }) } } },
      async (request) => ({ application: await service.adminReview(currentUser(request), request.params.id, request.body, ctxOf(request)) }),
    );

    for (const [path, suspend] of [['suspend', true], ['reinstate', false]] as const) {
      app.post(
        `/admin/organizers/:id/${path}`,
        {
          preHandler: [instance.requirePermission('users:manage'), instance.requireStepUp],
          schema: { tags: ['admin'], params: idParamSchema, body: adminEventActionSchema, response: { 200: okSchema } },
        },
        async (request) => {
          await service.setOrganizerSuspension(currentUser(request), request.params.id, suspend, request.body.reason, ctxOf(request));
          return { ok: true } as const;
        },
      );
    }
  };
}
