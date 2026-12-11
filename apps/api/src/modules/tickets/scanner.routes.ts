import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createScannerPinSchema, scannerAuthSchema, scannerCheckInSchema, type ScannerPin } from '@360events/shared';
import { AppError } from '../../lib/errors';
import { idParamSchema, okSchema, typed } from '../../lib/http-schemas';
import { ctxOf, currentUser } from '../../lib/request';
import type { CheckInResult, ScannerService, ScannerSession } from './scanner.service';

export function scannerRoutes(scanner: ScannerService, limits: { authMax: number; windowMs: number }) {
  return async (instance: FastifyInstance): Promise<void> => {
    const app = instance.withTypeProvider<ZodTypeProvider>();
    const organizer = [instance.requireAuth];

    app.addHook('onSend', async (_request, reply) => {
      void reply.header('Cache-Control', 'no-store');
    });

    /* ─── organizer ─── */
    app.post(
      '/organizer/events/:id/scanner-pins',
      { preHandler: organizer, schema: { tags: ['scanner'], params: idParamSchema, body: createScannerPinSchema, response: { 201: typed<{ pin: string; scannerPin: ScannerPin }>() } } },
      async (request, reply) => reply.status(201).send(await scanner.createPin(currentUser(request), request.params.id, request.body, ctxOf(request))),
    );

    app.get(
      '/organizer/events/:id/scanner-pins',
      { preHandler: organizer, schema: { tags: ['scanner'], params: idParamSchema, response: { 200: z.object({ pins: z.array(typed<ScannerPin>()) }) } } },
      async (request) => ({ pins: await scanner.listPins(currentUser(request), request.params.id) }),
    );

    app.delete(
      '/organizer/events/:id/scanner-pins/:pinId',
      { preHandler: organizer, schema: { tags: ['scanner'], params: z.object({ id: z.string(), pinId: z.string() }), response: { 200: okSchema } } },
      async (request) => {
        await scanner.revokePin(currentUser(request), request.params.id, request.params.pinId, ctxOf(request));
        return { ok: true } as const;
      },
    );

    app.get('/organizer/events/:id/attendees', { preHandler: organizer, schema: { tags: ['organizer'], params: idParamSchema } }, async (request) => ({
      attendees: await scanner.attendees(currentUser(request), request.params.id),
    }));

    /* ─── gate staff (no cookie session: PIN -> short-lived scanner token) ─── */
    app.post(
      '/scanner/auth',
      { config: { rateLimit: { max: limits.authMax, timeWindow: limits.windowMs } }, schema: { tags: ['scanner'], body: scannerAuthSchema, response: { 200: typed<ScannerSession>() } } },
      async (request) => scanner.authenticate(request.body, ctxOf(request)),
    );

    app.post(
      '/scanner/check-in',
      { schema: { tags: ['scanner'], body: scannerCheckInSchema, response: { 200: typed<CheckInResult>() } } },
      async (request) => {
        const header = request.headers.authorization;
        if (header === undefined || !header.startsWith('Bearer ')) {
          throw new AppError('INVALID_SCANNER_TOKEN', 'Scanner session expired. Enter the PIN again.', 401);
        }
        return scanner.checkIn(header.slice('Bearer '.length), request.body.code);
      },
    );
  };
}
