import { randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { passwordResets, sessions, users, type UserRow } from '../db/schema.js';
import { hashToken } from './sessions.js';

/** A reset link works for an hour (DESIGN.md §5). */
export const RESET_TTL_MS = 60 * 60_000;
/** At most one e-mail per account per minute. */
export const RESET_INTERVAL_MS = 60_000;

/**
 * Creates a reset token for the account with this email, cancelling older
 * unused ones. Returns null when there is no such account or one was sent
 * less than a minute ago; the caller answers the same either way.
 */
export async function createReset(
  db: Db,
  email: string,
): Promise<{ user: UserRow; token: string } | null> {
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user) return null;

  const token = randomBytes(32).toString('base64url');
  const created = await db.transaction(async (tx) => {
    // Serialises concurrent requests for the same account.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('update');
    const [last] = await tx
      .select({ createdAt: passwordResets.createdAt })
      .from(passwordResets)
      .where(eq(passwordResets.userId, user.id))
      .orderBy(desc(passwordResets.createdAt))
      .limit(1);
    if (last && Date.now() - last.createdAt.getTime() < RESET_INTERVAL_MS) return false;

    // Only the newest link works.
    await tx
      .update(passwordResets)
      .set({ usedAt: new Date() })
      .where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt)));
    await tx.insert(passwordResets).values({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    });
    return true;
  });
  return created ? { user, token } : null;
}

/**
 * Uses a reset token once: sets the new password and ends every session of
 * the account. Returns the ended session ids (to close their sockets), or
 * null if the token is unknown, used or expired.
 */
export async function useReset(
  db: Db,
  token: string,
  passwordHash: string,
): Promise<{ userId: string; sessionIds: string[] } | null> {
  return db.transaction(async (tx) => {
    // The update claims the token, so two concurrent uses can't both win.
    const [row] = await tx
      .update(passwordResets)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResets.tokenHash, hashToken(token)),
          isNull(passwordResets.usedAt),
          gt(passwordResets.expiresAt, new Date()),
        ),
      )
      .returning({ userId: passwordResets.userId });
    if (!row) return null;

    await tx.update(users).set({ passwordHash }).where(eq(users.id, row.userId));
    const ended = await tx
      .delete(sessions)
      .where(eq(sessions.userId, row.userId))
      .returning({ id: sessions.id });
    return { userId: row.userId, sessionIds: ended.map((s) => s.id) };
  });
}

/** After any password change: links e-mailed earlier stop working. */
export async function cancelResets(db: Db, userId: string): Promise<void> {
  await db
    .update(passwordResets)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)));
}
