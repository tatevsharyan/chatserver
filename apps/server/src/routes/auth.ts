import {
  DeleteAccountRequest,
  LoginRequest,
  RegisterRequest,
  WsCloseCode,
  type AuthResponse,
} from '@chat/shared';
import { eq, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../auth/password.js';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  setSessionCookie,
} from '../auth/sessions.js';
import { toPublicUser } from '../auth/users.js';
import { deleteAccount } from '../chats/deletion.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { uniqueViolation } from '../db/errors.js';
import { users } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

const EMAIL_TAKEN = () => new HttpError(409, 'email_taken', 'Email is already registered');
const USERNAME_TAKEN = () => new HttpError(409, 'username_taken', 'Username is already taken');

const clientInfo = (request: FastifyRequest) => ({
  userAgent: request.headers['user-agent'] ?? null,
  ip: request.ip ?? null,
});

export function authRoutes(
  app: FastifyInstance,
  db: Db,
  config: Config,
  registry: ConnectionRegistry,
): void {
  /** Deletes the session row and closes that session's sockets, and nothing else (R2). */
  const endSession = async (sessionId: string) => {
    await deleteSession(db, sessionId);
    registry.closeSession(sessionId, WsCloseCode.SessionEnded, 'session_ended');
  };

  app.post('/auth/register', async (request, reply) => {
    const body = parse(RegisterRequest, request.body);

    const [existing] = await db
      .select({ email: users.email })
      .from(users)
      .where(
        or(eq(users.email, body.email), sql`lower(${users.username}) = lower(${body.username})`),
      )
      .limit(1);
    if (existing) throw existing.email === body.email ? EMAIL_TAKEN() : USERNAME_TAKEN();

    const passwordHash = await hashPassword(body.password);
    let user;
    try {
      [user] = await db
        .insert(users)
        .values({ email: body.email, username: body.username, passwordHash })
        .returning();
    } catch (err) {
      // Lost a race with a concurrent registration.
      const constraint = uniqueViolation(err);
      if (constraint === null) throw err;
      throw constraint.includes('email') ? EMAIL_TAKEN() : USERNAME_TAKEN();
    }

    const { token } = await createSession(db, {
      userId: user!.id,
      remember: body.remember,
      ...clientInfo(request),
    });
    setSessionCookie(reply, token, body.remember, config.COOKIE_SECURE);
    const res: AuthResponse = { user: toPublicUser(user!) };
    return reply.code(201).send(res);
  });

  app.post('/auth/login', async (request, reply) => {
    const body = parse(LoginRequest, request.body);

    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    const ok = user
      ? await verifyPassword(user.passwordHash, body.password)
      : await verifyAgainstDummy(body.password);
    if (!user || !ok) {
      throw new HttpError(401, 'invalid_credentials', 'Wrong email or password');
    }

    // Replace, don't stack, a session this browser already had.
    if (request.auth) await endSession(request.auth.session.id);

    const { token } = await createSession(db, {
      userId: user.id,
      remember: body.remember,
      ...clientInfo(request),
    });
    setSessionCookie(reply, token, body.remember, config.COOKIE_SECURE);
    const res: AuthResponse = { user: toPublicUser(user) };
    return res;
  });

  /** Ends only this browser's session (R2). Idempotent. */
  app.post('/auth/logout', async (request, reply) => {
    if (request.auth) await endSession(request.auth.session.id);
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: requireAuth }, async (request): Promise<AuthResponse> => {
    return { user: toPublicUser(authOf(request).user) };
  });

  /**
   * Deletes the account (R10, §5). The current password confirms it. Owned
   * rooms go with their files; messages elsewhere stay as "deleted user" (Q5).
   * Every session ends and every tab is signed out.
   */
  app.delete('/me', { preHandler: requireAuth }, async (request, reply) => {
    const { password } = parse(DeleteAccountRequest, request.body);
    const { user } = authOf(request);
    if (!(await verifyPassword(user.passwordHash, password))) {
      throw new HttpError(403, 'wrong_password', 'Wrong password');
    }

    const gone = await deleteAccount(db, user.id, config.FILES_DIR, request.log);

    for (const { chatId, memberIds } of gone.ownedRooms) {
      for (const id of memberIds) {
        registry.sendToUser(id, {
          type: 'membership',
          chatId,
          userId: user.id,
          change: 'room_deleted',
        });
      }
    }
    for (const { chatId, memberIds } of gone.leftChats) {
      for (const id of memberIds) {
        registry.sendToUser(id, { type: 'membership', chatId, userId: user.id, change: 'left' });
      }
    }
    for (const id of gone.friendIds) {
      registry.sendToUser(id, { type: 'friend.update', userId: user.id, change: 'removed' });
    }
    for (const sessionId of gone.sessionIds) {
      registry.closeSession(sessionId, WsCloseCode.SessionEnded, 'account_deleted');
    }
    clearSessionCookie(reply);
    return reply.code(204).send();
  });
}
