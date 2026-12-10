import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config';
import { AppError, forbidden } from '../lib/errors';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Server-to-server callback authenticated by HMAC signature instead of a browser Origin. */
const ORIGIN_CHECK_EXEMPT_PATHS = new Set(['/api/v1/webhooks/paystack']);

export async function registerSecurity(app: FastifyInstance, config: AppConfig): Promise<void> {
  await app.register(helmet);
  await app.register(cors, {
    origin: config.allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimit.globalMax,
    timeWindow: config.rateLimit.windowMs,
    errorResponseBuilder: () => new AppError('RATE_LIMITED', 'Too many requests. Please slow down and try again shortly.', 429),
  });

  // CSRF defence for cookie sessions: a mutating request must come from one of our own origins.
  app.addHook('onRequest', async (request) => {
    if (!MUTATING_METHODS.has(request.method)) return;
    const path = request.url.split('?')[0] ?? request.url;
    if (ORIGIN_CHECK_EXEMPT_PATHS.has(path)) return;
    const origin = request.headers.origin;
    if (origin === undefined || !config.allowedOrigins.includes(origin)) {
      throw forbidden('FORBIDDEN_ORIGIN', 'This request came from an origin that is not allowed.');
    }
  });
}
