import fastifyCookie from '@fastify/cookie';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { HttpError } from '../http/errors.js';
import {
  type AuthContext,
  SESSION_COOKIE,
  clearSessionCookie,
  findSession,
  setSessionCookie,
  touchSession,
} from './sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set when the request carries a valid session cookie. */
    auth: AuthContext | null;
  }
}

/**
 * Resolves the session cookie on every request. Registered directly on the
 * root instance (not via app.register) so the hook applies to all routes.
 */
export async function registerAuth(app: FastifyInstance, db: Db, config: Config): Promise<void> {
  await app.register(fastifyCookie);
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return;

    const auth = await findSession(db, token);
    if (!auth) {
      clearSessionCookie(reply);
      return;
    }
    request.auth = auth;

    if ((await touchSession(db, auth.session)) && auth.session.remember) {
      // Roll the persistent cookie's expiry along with the session row.
      setSessionCookie(reply, token, true, config.COOKIE_SECURE);
    }
  });
}

/** preHandler for routes that need a signed-in user. */
export async function requireAuth(request: FastifyRequest): Promise<void> {
  if (!request.auth) throw new HttpError(401, 'unauthenticated', 'Sign in required');
}

/** For handlers behind `requireAuth`. */
export function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new HttpError(401, 'unauthenticated', 'Sign in required');
  return request.auth;
}
