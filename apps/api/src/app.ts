import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { sql } from 'drizzle-orm';
import type { AppConfig } from './config';
import type { Database } from './db/client';
import { buildLoggerConfig } from './lib/logger';
import { AuthService } from './modules/auth/auth.service';
import { authRoutes } from './modules/auth/auth.routes';
import { SessionService } from './modules/auth/sessions';
import { registerAuth } from './plugins/auth';
import type { JobQueue } from './jobs/queue';
import { Notifier } from './modules/notifications/notifier';
import { financeRoutes } from './modules/finance/finance.routes';
import { ordersRoutes } from './modules/orders/orders.routes';
import { scannerRoutes } from './modules/tickets/scanner.routes';
import { webhookRoutes } from './modules/payments/webhook.routes';
import { eventsRoutes } from './modules/events/events.routes';
import { organizersRoutes } from './modules/organizers/organizers.routes';
import { createServices } from './services';
import { registerErrorHandling } from './plugins/errors';
import { registerSecurity } from './plugins/security';
import type { Providers } from './providers';
import type { FailureLimiter } from './lib/failure-limiter';

export interface BuildAppDeps {
  config: AppConfig;
  db: Database;
  providers: Providers;
  /** Durable job queue (pg-boss in production, in-memory in tests). */
  queue: JobQueue;
  /** Injectable clock (ms since epoch). Tests use it to jump past OTP expiry and TOTP steps. */
  now?: () => number;
  /** Optional Fastify logger stream (tests use it to inspect redaction). */
  logStream?: { write(chunk: string): void };
  loginLimiter?: FailureLimiter;
  stepUpLimiter?: FailureLimiter;
}

/**
 * Builds the Fastify instance without listening, so tests can `inject()` requests and Phase 4
 * can register more module routes on the same instance before `ready()`.
 */
export async function buildApp(deps: BuildAppDeps): Promise<FastifyInstance> {
  const { config, db, providers, queue } = deps;
  const now = deps.now ?? Date.now;

  const logger = {
    ...buildLoggerConfig(config.logLevel),
    ...(deps.logStream === undefined ? {} : { stream: deps.logStream }),
  };
  const app = Fastify({
    logger,
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
    disableRequestLogging: config.env === 'test',
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registerErrorHandling(app);
  await registerSecurity(app, config);

  await app.register(swagger, {
    openapi: { info: { title: '360Events API', version: '0.1.0' } },
    transform: jsonSchemaTransform,
  });
  if (!config.isProduction) {
    await app.register(swaggerUi, { routePrefix: '/api/docs', staticCSP: true });
  }

  const sessions = new SessionService(db, config, now);
  const auth = new AuthService({
    db,
    config,
    email: providers.email,
    sessions,
    logger: app.log,
    now,
    ...(deps.loginLimiter === undefined ? {} : { loginLimiter: deps.loginLimiter }),
    ...(deps.stepUpLimiter === undefined ? {} : { stepUpLimiter: deps.stepUpLimiter }),
  });
  registerAuth(app, { cookieName: config.session.cookieName, sessions, auth });

  app.get('/healthz', async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok' };
    } catch (error: unknown) {
      app.log.error({ err: error }, 'health check: database unreachable');
      return reply.status(503).send({ status: 'degraded' });
    }
  });

  const services = createServices({
    db,
    config,
    providers,
    queue,
    notifier: new Notifier(queue),
    now,
    logger: app.log,
  });

  await app.register(authRoutes({ config, auth, sessions }), { prefix: '/api/v1/auth' });
  await app.register(organizersRoutes(services.organizers, { resolveMax: config.rateLimit.authMax * 2, windowMs: config.rateLimit.windowMs }), { prefix: '/api/v1' });
  await app.register(eventsRoutes(services.events), { prefix: '/api/v1' });
  await app.register(ordersRoutes(services.orders, services.payments, services.tickets, { payMax: config.rateLimit.authMax, windowMs: config.rateLimit.windowMs }), { prefix: '/api/v1' });
  await app.register(scannerRoutes(services.scanner, { authMax: config.rateLimit.authMax, windowMs: config.rateLimit.windowMs }), { prefix: '/api/v1' });
  await app.register(financeRoutes(services), { prefix: '/api/v1' });
  await app.register(webhookRoutes(services.payments), { prefix: '/api/v1' });

  return app;
}
