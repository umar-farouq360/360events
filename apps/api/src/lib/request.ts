import type { FastifyRequest } from 'fastify';
import { unauthenticated } from './errors';
import type { RequestContext } from './audit';
import type { AuthUser } from '../modules/auth/types';

export const ctxOf = (request: FastifyRequest): RequestContext => ({
  ip: request.ip,
  userAgent: request.headers['user-agent'] ?? null,
});

export const currentUser = (request: FastifyRequest): AuthUser => {
  if (request.user === null) throw unauthenticated();
  return request.user;
};
