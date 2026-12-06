import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, ne } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { Db } from '../db/client.js';
import { sessions, users, type SessionRow, type UserRow } from '../db/schema.js';

export const SESSION_COOKIE = 'sid';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Keep me signed in": persistent cookie, rolling 30-day expiry. */
export const REMEMBER_TTL_MS = 30 * DAY;
/** Otherwise: browser-session cookie, and the server forgets the session after 12 idle hours. */
export const SHORT_TTL_MS = 12 * HOUR;
/** Extend `last_seen_at`/`expires_at` at most this often, to avoid a DB write per request. */
const TOUCH_INTERVAL_MS = MINUTE;

const ttl = (remember: boolean) => (remember ? REMEMBER_TTL_MS : SHORT_TTL_MS);

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface NewSession {
  userId: string;
  remember: boolean;
  userAgent: string | null;
  ip: string | null;
}

export async function createSession(
  db: Db,
  input: NewSession,
): Promise<{ token: string; session: SessionRow }> {
  const token = randomBytes(32).toString('base64url');
  const [session] = await db
    .insert(sessions)
    .values({
      ...input,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + ttl(input.remember)),
    })
    .returning();
  return { token, session: session! };
}

export interface AuthContext {
  user: UserRow;
  session: SessionRow;
}

/** Looks up an unexpired session by its raw cookie token. */
export async function findSession(db: Db, token: string): Promise<AuthContext | null> {
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

/** Slides the session's expiry forward. Returns true if the row was updated. */
export async function touchSession(db: Db, session: SessionRow): Promise<boolean> {
  const now = Date.now();
  if (now - session.lastSeenAt.getTime() < TOUCH_INTERVAL_MS) return false;
  await db
    .update(sessions)
    .set({ lastSeenAt: new Date(now), expiresAt: new Date(now + ttl(session.remember)) })
    .where(eq(sessions.id, session.id));
  return true;
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export function setSessionCookie(
  reply: FastifyReply,
  token: string,
  remember: boolean,
  secure: boolean,
): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure,
    // No maxAge → cookie dies when the browser closes.
    ...(remember ? { maxAge: REMEMBER_TTL_MS / 1000 } : {}),
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** My unexpired sessions, most recently used first. */
export async function listSessions(db: Db, userId: string): Promise<SessionRow[]> {
  return db
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.lastSeenAt));
}

/** Deletes one of my sessions. False if it isn't mine (or doesn't exist). */
export async function revokeSession(db: Db, userId: string, sessionId: string): Promise<boolean> {
  const rows = await db
    .delete(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .returning({ id: sessions.id });
  return rows.length > 0;
}

/** Deletes all my sessions except `keepId`. Returns the deleted ids. */
export async function revokeOtherSessions(
  db: Db,
  userId: string,
  keepId: string,
): Promise<string[]> {
  const rows = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.id, keepId)))
    .returning({ id: sessions.id });
  return rows.map((r) => r.id);
}
