import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  accountDeleteSchema,
  loginSchema,
  otpRequestSchema,
  otpVerifySchema,
  passwordResetSchema,
  reauthSchema,
  registerSchema,
  stepUpSchema,
  totpEnableSchema,
} from '@360events/shared';
import type { AppConfig } from '../../config';
import type { RequestContext } from '../../lib/audit';
import { badRequest, unauthenticated } from '../../lib/errors';
import type { AuthService } from './auth.service';
import { okResponseSchema, totpSetupResponseSchema, userResponseSchema } from './auth.schemas';
import type { SessionService } from './sessions';
import type { AuthUser } from './types';

export interface AuthRoutesDeps {
  config: AppConfig;
  auth: AuthService;
  sessions: SessionService;
}

const ctxOf = (request: FastifyRequest): RequestContext => ({
  ip: request.ip,
  userAgent: request.headers['user-agent'] ?? null,
});

const currentUser = (request: FastifyRequest): AuthUser => {
  if (request.user === null) throw unauthenticated();
  return request.user;
};

export function authRoutes(deps: AuthRoutesDeps) {
  return async (instance: FastifyInstance): Promise<void> => {
    const app = instance.withTypeProvider<ZodTypeProvider>();
    const { config, auth, sessions } = deps;
    const strict = { rateLimit: { max: config.rateLimit.authMax, timeWindow: config.rateLimit.windowMs } };
    const ok = { ok: true } as const;

    // Auth responses carry personal data and session state: never cache them.
    app.addHook('onSend', async (_request, reply) => {
      void reply.header('Cache-Control', 'no-store');
    });

    const setSessionCookie = (reply: FastifyReply, token: string, expiresAt: Date): void => {
      void reply.setCookie(config.session.cookieName, token, {
        httpOnly: true,
        secure: config.session.secureCookie,
        sameSite: 'lax',
        path: '/',
        expires: expiresAt,
      });
    };
    const clearSessionCookie = (reply: FastifyReply): void => {
      void reply.clearCookie(config.session.cookieName, {
        httpOnly: true,
        secure: config.session.secureCookie,
        sameSite: 'lax',
        path: '/',
      });
    };

    app.post(
      '/register',
      { config: strict, schema: { tags: ['auth'], body: registerSchema, response: { 201: userResponseSchema } } },
      async (request, reply) => {
        const result = await auth.register(request.body, ctxOf(request));
        setSessionCookie(reply, result.token, result.expiresAt);
        return reply.status(201).send({ user: result.user });
      },
    );

    app.post(
      '/login',
      { config: strict, schema: { tags: ['auth'], body: loginSchema, response: { 200: userResponseSchema } } },
      async (request, reply) => {
        const result = await auth.login(request.body, ctxOf(request));
        setSessionCookie(reply, result.token, result.expiresAt);
        return { user: result.user };
      },
    );

    app.post(
      '/logout',
      { schema: { tags: ['auth'], response: { 200: okResponseSchema } } },
      async (request, reply) => {
        if (request.user !== null) await sessions.revoke(request.user.sessionId);
        clearSessionCookie(reply);
        return ok;
      },
    );

    app.get(
      '/me',
      { preHandler: [instance.requireAuth], schema: { tags: ['auth'], response: { 200: userResponseSchema } } },
      async (request) => ({ user: await auth.getProfile(currentUser(request).id) }),
    );

    app.post(
      '/otp/request',
      { config: strict, schema: { tags: ['auth'], body: otpRequestSchema, response: { 200: okResponseSchema } } },
      async (request) => {
        await auth.requestOtp(request.body.email, request.body.purpose);
        return ok;
      },
    );

    app.post(
      '/otp/verify',
      { config: strict, schema: { tags: ['auth'], body: otpVerifySchema, response: { 200: okResponseSchema } } },
      async (request) => {
        if (request.body.purpose !== 'verify_email') {
          throw badRequest('WRONG_ENDPOINT', 'Use the password reset endpoint to redeem a reset code.');
        }
        await auth.verifyEmail(request.body.email, request.body.code);
        return ok;
      },
    );

    app.post(
      '/password/reset',
      { config: strict, schema: { tags: ['auth'], body: passwordResetSchema, response: { 200: okResponseSchema } } },
      async (request) => {
        await auth.resetPassword(request.body, ctxOf(request));
        return ok;
      },
    );

    app.post(
      '/totp/setup',
      {
        config: strict,
        preHandler: [instance.requireAuth],
        schema: { tags: ['auth'], body: reauthSchema, response: { 200: totpSetupResponseSchema } },
      },
      async (request) => auth.setupTotp(currentUser(request), request.body.password),
    );

    app.post(
      '/totp/enable',
      {
        config: strict,
        preHandler: [instance.requireAuth],
        schema: { tags: ['auth'], body: totpEnableSchema, response: { 200: userResponseSchema } },
      },
      async (request) => ({ user: await auth.enableTotp(currentUser(request), request.body.code, ctxOf(request)) }),
    );

    app.post(
      '/totp/disable',
      {
        config: strict,
        preHandler: [instance.requireAuth],
        schema: { tags: ['auth'], body: stepUpSchema, response: { 200: userResponseSchema } },
      },
      async (request) => ({ user: await auth.disableTotp(currentUser(request), request.body, ctxOf(request)) }),
    );

    app.post(
      '/account/delete',
      {
        config: strict,
        preHandler: [instance.requireAuth],
        schema: { tags: ['auth'], body: accountDeleteSchema, response: { 200: okResponseSchema } },
      },
      async (request, reply) => {
        await auth.deleteAccount(currentUser(request), request.body.password, ctxOf(request));
        clearSessionCookie(reply);
        return ok;
      },
    );
  };
}
