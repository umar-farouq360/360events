import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { stepUpSchema, type AdminPermission } from '@360events/shared';
import { badRequest, forbidden, unauthenticated } from '../lib/errors';
import type { AuthService } from '../modules/auth/auth.service';
import type { SessionService } from '../modules/auth/sessions';
import type { AuthUser } from '../modules/auth/types';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the session loader; null when there is no valid session cookie. */
    user: AuthUser | null;
  }
  interface FastifyInstance {
    /** 401 unless a valid session exists. */
    requireAuth: preHandlerAsyncHookHandler;
    /** 401/403 unless signed in with a verified email (needed before checkout, §3.1). */
    requireVerifiedEmail: preHandlerAsyncHookHandler;
    /** Server-side permission check. Role labels alone are never enough (§5.4). */
    requirePermission: (...permissions: AdminPermission[]) => preHandlerAsyncHookHandler;
    /**
     * Password re-entry + TOTP (§19.3). The route's body schema MUST extend stepUpSchema, otherwise
     * validation strips `password`/`totpCode` before this hook runs and the request is rejected.
     */
    requireStepUp: preHandlerAsyncHookHandler;
  }
}

export interface AuthPluginDeps {
  cookieName: string;
  sessions: SessionService;
  auth: AuthService;
}

export function registerAuth(app: FastifyInstance, deps: AuthPluginDeps): void {
  app.decorateRequest('user', null);

  // Resolve the session once per request; guards below only inspect request.user.
  app.addHook('onRequest', async (request: FastifyRequest) => {
    const token = request.cookies[deps.cookieName];
    if (token === undefined || token === '') return;
    request.user = await deps.sessions.resolve(token);
  });

  const requireAuth: preHandlerAsyncHookHandler = async (request: FastifyRequest) => {
    if (request.user === null) throw unauthenticated();
  };

  const requireVerifiedEmail: preHandlerAsyncHookHandler = async (request: FastifyRequest) => {
    if (request.user === null) throw unauthenticated();
    if (!request.user.emailVerified) {
      throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your email address to continue.');
    }
  };

  const requirePermission =
    (...permissions: AdminPermission[]): preHandlerAsyncHookHandler =>
    async (request: FastifyRequest) => {
      const user = request.user;
      if (user === null) throw unauthenticated();
      const allowed =
        user.roles.includes('admin') && permissions.every((permission) => user.adminPermissions.includes(permission));
      if (!allowed) throw forbidden('FORBIDDEN', 'You do not have permission to do this.');
    };

  const requireStepUp: preHandlerAsyncHookHandler = async (request: FastifyRequest, _reply: FastifyReply) => {
    if (request.user === null) throw unauthenticated();
    const parsed = stepUpSchema.safeParse(request.body);
    if (!parsed.success) {
      throw badRequest('STEP_UP_REQUIRED', 'Enter your password and authenticator code to confirm this action.');
    }
    await deps.auth.verifyStepUp(request.user.id, parsed.data);
  };

  app.decorate('requireAuth', requireAuth);
  app.decorate('requireVerifiedEmail', requireVerifiedEmail);
  app.decorate('requirePermission', requirePermission);
  app.decorate('requireStepUp', requireStepUp);
}
