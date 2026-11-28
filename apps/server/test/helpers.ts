import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ensureGlobalChat } from '../src/chats/global.js';
import { createDb, type Db } from '../src/db/client.js';

export const TEST_DATABASE_URL =
  process.env.DATABASE_URL_TEST ?? 'postgres://chat:chat@localhost:5432/chat_test';

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  close: () => Promise<void>;
}

export async function createTestApp(): Promise<TestContext> {
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: TEST_DATABASE_URL,
    PUBLIC_DIR: '/nonexistent',
  });
  const { db, pool } = createDb(TEST_DATABASE_URL);
  const app = await buildApp({ db, config, logger: false });
  await app.ready();
  return {
    app,
    db,
    close: async () => {
      await app.close();
      await pool.end();
    },
  };
}

/** Empties every table, then recreates the global chat. */
export async function resetDb(db: Db): Promise<void> {
  // CASCADE also empties chats (owner_id) and messages (author_id, chat_id).
  await db.execute(sql`truncate table users, chats, messages restart identity cascade`);
  await ensureGlobalChat(db);
}
