import { existsSync } from 'node:fs';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { sql } from 'drizzle-orm';
import { FILE_MAX_BYTES, type HealthResponse } from '@chat/shared';
import { registerAuth } from './auth/hooks.js';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { presenceAudience } from './chats/rooms.js';
import { registerErrorHandler } from './http/errors.js';
import { PresenceTracker } from './realtime/presence.js';
import { ConnectionRegistry } from './realtime/registry.js';
import { registerRealtime } from './realtime/ws.js';
import { smtpMailer, type Mailer } from './mail/mailer.js';
import { accountRoutes } from './routes/account.js';
import { authRoutes } from './routes/auth.js';
import { chatRoutes } from './routes/chats.js';
import { friendRoutes } from './routes/friends.js';
import { roomRoutes } from './routes/rooms.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Open WebSockets of this process. */
    realtime: ConnectionRegistry;
    /** Online/AFK/offline per user (R3). */
    presence: PresenceTracker;
  }
}

export interface AppDeps {
  db: Db;
  config: Config;
  logger?: FastifyServerOptions['logger'];
  /** Defaults to SMTP at SMTP_URL; tests pass a recorder. */
  mailer?: Mailer;
}

export async function buildApp({
  db,
  config,
  logger = true,
  mailer = smtpMailer(config.SMTP_URL, config.MAIL_FROM),
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger });

  // Accept only JSON and multipart bodies. A cross-site <form> can send
  // text/plain without a CORS preflight, so that parser is removed.
  app.removeContentTypeParser('text/plain');

  registerErrorHandler(app);
  await registerAuth(app, db, config);
  // File messages (DESIGN.md §9). Hard caps here; the image/file limits are
  // enforced per kind while streaming (chats/files.ts).
  await app.register(fastifyMultipart, {
    limits: { fileSize: FILE_MAX_BYTES, files: 1, fields: 4, fieldSize: 16 * 1024, parts: 6 },
  });

  const registry = new ConnectionRegistry();
  // Presence goes to everyone who shares a chat with the user (§6). The
  // audience lookup is async, so send the status as it is *then*: a quick
  // online → offline can't arrive out of order and leave a stale dot.
  const presence: PresenceTracker = new PresenceTracker(registry, (userId) => {
    presenceAudience(db, userId)
      .then((audience) => {
        const event = { type: 'presence', userId, status: presence.statusOf(userId) } as const;
        for (const id of audience) registry.sendToUser(id, event);
      })
      .catch((err: unknown) => app.log.error({ err, userId }, 'presence fan-out failed'));
  });
  app.decorate('realtime', registry);
  app.decorate('presence', presence);
  await registerRealtime(app, registry, presence, config);

  app.get('/health', async (): Promise<HealthResponse> => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });

  authRoutes(app, db, config, registry);
  accountRoutes(app, db, config, registry, mailer);
  chatRoutes(app, db, registry, presence, config);
  roomRoutes(app, db, registry, config);
  friendRoutes(app, db, registry, presence);

  // Built web app (apps/web → apps/server/public). Absent in dev and tests.
  if (existsSync(config.PUBLIC_DIR)) {
    await app.register(fastifyStatic, { root: config.PUBLIC_DIR });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && request.headers.accept?.includes('text/html')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not_found' });
    });
  }

  return app;
}
