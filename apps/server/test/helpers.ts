import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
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

/** Empties every table. */
export async function resetDb(db: Db): Promise<void> {
  // CASCADE also empties chats (owner_id) and messages (author_id, chat_id).
  await db.execute(sql`truncate table users, chats, messages restart identity cascade`);
}

export interface TestUser {
  id: string;
  username: string;
  sid: string;
}

/** Registers `username` (email `<username>@example.com`, password "correct-horse"). */
export async function registerUser(app: FastifyInstance, username: string): Promise<TestUser> {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email: `${username}@example.com`, username, password: 'correct-horse' },
  });
  if (res.statusCode !== 201) throw new Error(`register ${username}: ${res.statusCode}`);
  return {
    id: res.json().user.id,
    username,
    sid: res.cookies.find((c) => c.name === 'sid')!.value,
  };
}

/** Creates a room owned by `owner` and returns its id. */
export async function createRoomAs(
  app: FastifyInstance,
  owner: TestUser,
  name: string,
  visibility: 'public' | 'private' = 'public',
): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/rooms',
    payload: { name, visibility },
    cookies: { sid: owner.sid },
  });
  if (res.statusCode !== 201) throw new Error(`create room ${name}: ${res.statusCode} ${res.body}`);
  return res.json().chat.id;
}

/** Joins a room (public, or private with an invitation). */
export async function joinRoomAs(app: FastifyInstance, user: TestUser, chatId: string) {
  return app.inject({ method: 'POST', url: `/rooms/${chatId}/join`, cookies: { sid: user.sid } });
}
