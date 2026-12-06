import {
  ChangePasswordRequest,
  ForgotPasswordRequest,
  ResetPasswordRequest,
  WsCloseCode,
  type RevokeOthersResponse,
  type SessionsResponse,
} from '@chat/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf, requireAuth } from '../auth/hooks.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { RESET_TTL_MS, cancelResets, createReset, useReset } from '../auth/resets.js';
import {
  clearSessionCookie,
  listSessions,
  revokeOtherSessions,
  revokeSession,
} from '../auth/sessions.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import type { Mailer } from '../mail/mailer.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

const SessionParams = z.object({ id: z.string().uuid() });

/** Sessions screen and passwords (DESIGN.md §5). */
export function accountRoutes(
  app: FastifyInstance,
  db: Db,
  config: Config,
  registry: ConnectionRegistry,
  mailer: Mailer,
): void {
  const closeSessions = (ids: string[], reason: string) => {
    for (const id of ids) registry.closeSession(id, WsCloseCode.SessionEnded, reason);
  };

  app.get('/sessions', { preHandler: requireAuth }, async (request): Promise<SessionsResponse> => {
    const { user, session } = authOf(request);
    const rows = await listSessions(db, user.id);
    return {
      sessions: rows.map((s) => ({
        id: s.id,
        userAgent: s.userAgent,
        ip: s.ip,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        current: s.id === session.id,
      })),
    };
  });

  /** Signs out one of my sessions and closes its tabs, nothing else (R2). Others' ids are 404. */
  app.delete('/sessions/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(SessionParams, request.params);
    const { user, session } = authOf(request);
    if (!(await revokeSession(db, user.id, id))) {
      throw new HttpError(404, 'not_found', 'No such session');
    }
    closeSessions([id], 'session_revoked');
    if (id === session.id) clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.post(
    '/sessions/revoke-others',
    { preHandler: requireAuth },
    async (request): Promise<RevokeOthersResponse> => {
      const { user, session } = authOf(request);
      const ids = await revokeOtherSessions(db, user.id, session.id);
      closeSessions(ids, 'session_revoked');
      return { revoked: ids.length };
    },
  );

  /** Needs the current password. Keeps this session and signs out every other one. */
  app.post('/auth/password/change', { preHandler: requireAuth }, async (request, reply) => {
    const body = parse(ChangePasswordRequest, request.body);
    const { user, session } = authOf(request);
    if (!(await verifyPassword(user.passwordHash, body.currentPassword))) {
      throw new HttpError(403, 'wrong_password', 'Current password is wrong');
    }
    const passwordHash = await hashPassword(body.newPassword);
    await db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    await cancelResets(db, user.id);
    closeSessions(await revokeOtherSessions(db, user.id, session.id), 'password_changed');
    return reply.code(204).send();
  });

  /**
   * Always 204, so it can't be used to find out who has an account. The mail
   * is sent after the reply is decided and its failure is only logged.
   */
  app.post('/auth/password/forgot', async (request, reply) => {
    const { email } = parse(ForgotPasswordRequest, request.body);
    const reset = await createReset(db, email);
    if (reset) {
      // The token goes after '#', so it never reaches a server log or a Referer.
      const link = `${config.APP_URL}/#/reset/${reset.token}`;
      mailer
        .send({
          to: reset.user.email,
          subject: 'Reset your Chat password',
          text: [
            `Hi ${reset.user.username},`,
            '',
            'Someone (hopefully you) asked to reset your Chat password. Open this link to choose a new one:',
            '',
            link,
            '',
            `The link works once, for ${RESET_TTL_MS / 60_000} minutes. Resetting signs you out everywhere.`,
            "If you didn't ask for this, ignore this e-mail; your password stays the same.",
          ].join('\n'),
        })
        .catch((err: unknown) => request.log.error({ err }, 'could not send reset e-mail'));
    }
    return reply.code(204).send();
  });

  /** Sets a new password with a token from the e-mail and signs out every session. */
  app.post('/auth/password/reset', async (request, reply) => {
    const body = parse(ResetPasswordRequest, request.body);
    const result = await useReset(db, body.token, await hashPassword(body.newPassword));
    if (!result) {
      throw new HttpError(400, 'invalid_token', 'This reset link is invalid or has expired');
    }
    closeSessions(result.sessionIds, 'password_reset');
    clearSessionCookie(reply);
    return reply.code(204).send();
  });
}
