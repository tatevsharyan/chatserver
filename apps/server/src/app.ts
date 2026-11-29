import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { sql } from 'drizzle-orm';
import type { HealthResponse } from '@chat/shared';
import { registerAuth } from './auth/hooks.js';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { registerErrorHandler } from './http/errors.js';
import { PresenceTracker } from './realtime/presence.js';
import { ConnectionRegistry } from './realtime/registry.js';
import { registerRealtime } from './realtime/ws.js';
import { authRoutes } from './routes/auth.js';
import { chatRoutes } from './routes/chats.js';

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
}

export async function buildApp({ db, config, logger = true }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger });

  // Accept only JSON (and, later, multipart) bodies. A cross-site <form> can send
  // text/plain without a CORS preflight, so that parser is removed.
  app.removeContentTypeParser('text/plain');

  registerErrorHandler(app);
  await registerAuth(app, db, config);

  const registry = new ConnectionRegistry();
  // Stage 1: everyone signed in shares the global chat, so every presence
  // change goes to every socket. Step 6/10: only friends and room co-members.
  const presence = new PresenceTracker(registry, (userId, status) =>
    registry.broadcast({ type: 'presence', userId, status }),
  );
  app.decorate('realtime', registry);
  app.decorate('presence', presence);
  await registerRealtime(app, registry, presence, config);

  app.get('/health', async (): Promise<HealthResponse> => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });

  authRoutes(app, db, config, registry);
  chatRoutes(app, db, registry, presence);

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
