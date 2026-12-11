import type { FastifyInstance } from 'fastify';
import type { PaymentsService } from './payments.service';

/**
 * Lives in its own encapsulated scope so that ONLY this route receives the raw request bytes: Paystack's
 * HMAC is computed over the exact body, and re-serialising parsed JSON would change it.
 */
export function webhookRoutes(payments: PaymentsService) {
  return async (instance: FastifyInstance): Promise<void> => {
    instance.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });

    instance.post(
      '/webhooks/paystack',
      { config: { rateLimit: false }, schema: { hide: true } },
      async (request, reply) => {
        const signature = request.headers['x-paystack-signature'];
        const raw = request.body;
        if (!Buffer.isBuffer(raw)) return reply.status(400).send({ error: { code: 'INVALID_PAYLOAD', message: 'Expected a JSON body.' } });
        await payments.handleWebhook(raw, typeof signature === 'string' ? signature : undefined);
        return { received: true };
      },
    );
  };
}
