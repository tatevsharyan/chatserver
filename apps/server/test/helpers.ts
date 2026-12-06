import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, type Db } from '../src/db/client.js';
import type { Mail } from '../src/mail/mailer.js';

export const TEST_DATABASE_URL =
  process.env.DATABASE_URL_TEST ?? 'postgres://chat:chat@localhost:5432/chat_test';

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  /** This app's FILES_DIR: a fresh temp directory, removed on close. */
  filesDir: string;
  /** E-mails the app "sent", in order. */
  mail: Mail[];
  close: () => Promise<void>;
}

export async function createTestApp(): Promise<TestContext> {
  const filesDir = await mkdtemp(path.join(tmpdir(), 'chat-files-'));
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: TEST_DATABASE_URL,
    PUBLIC_DIR: '/nonexistent',
    FILES_DIR: filesDir,
  });
  const { db, pool } = createDb(TEST_DATABASE_URL);
  const mail: Mail[] = [];
  const mailer = { send: async (m: Mail) => void mail.push(m) };
  const app = await buildApp({ db, config, logger: false, mailer });
  await app.ready();
  return {
    app,
    db,
    filesDir,
    mail,
    close: async () => {
      await app.close();
      await pool.end();
      await rm(filesDir, { recursive: true, force: true });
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

/**
 * A multipart/form-data body built by hand, so tests control the exact bytes
 * (light-my-request takes it as a Buffer plus the content-type header).
 */
export function multipart(
  parts: (
    | { name: string; value: string }
    | { name: string; filename: string; data: Buffer; type?: string }
  )[],
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----chat-test-${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const p of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"`;
    if ('filename' in p) {
      head += `; filename="${p.filename}"\r\nContent-Type: ${p.type ?? 'application/octet-stream'}`;
    }
    chunks.push(Buffer.from(`${head}\r\n\r\n`));
    chunks.push('data' in p ? p.data : Buffer.from(p.value));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

/** Smallest valid-looking PNG header, padded to `size` bytes. */
export const fakePng = (size = 64) => {
  const b = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b;
};
