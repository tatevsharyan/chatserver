import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { sql } from 'drizzle-orm';
import type { HealthResponse } from '@chat/shared';
import type { Config } from './config.js';
import type { Db } from './db/client.js';

export interface AppDeps {
  db: Db;
  config: Config;
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp({ db, config, logger = true }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger });

  app.get('/health', async (): Promise<HealthResponse> => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });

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
