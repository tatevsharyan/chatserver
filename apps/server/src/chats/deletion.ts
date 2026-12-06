import { rm } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray, ne, notExists, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { chatMembers, chats, friendships, messages, sessions, users } from '../db/schema.js';

/*
 * Room deletion (R9) and account deletion (R10, Q5), DESIGN.md §5.
 * Rows go in one transaction; file directories are removed after the commit,
 * so a failure there can only leave stray files behind, never a room whose
 * files are already gone.
 */

/** Removes <FILES_DIR>/<chat_id>/ for each chat. Logged, never thrown: the rows are gone already. */
async function removeChatDirs(filesDir: string, chatIds: string[], log: FastifyBaseLogger) {
  for (const id of chatIds) {
    try {
      await rm(path.join(filesDir, id), { recursive: true, force: true });
    } catch (err) {
      log.error({ err, chatId: id }, 'could not remove chat files');
    }
  }
}

/**
 * Deletes a room with its messages, attachments, memberships, bans and
 * invitations (all cascade), then its files on disk (R9). Returns who was a
 * member, to tell them.
 */
export async function deleteRoom(
  db: Db,
  chatId: string,
  filesDir: string,
  log: FastifyBaseLogger,
): Promise<string[]> {
  const members = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ userId: chatMembers.userId })
      .from(chatMembers)
      .where(eq(chatMembers.chatId, chatId));
    await tx.delete(chats).where(eq(chats.id, chatId));
    return rows.map((r) => r.userId);
  });
  await removeChatDirs(filesDir, [chatId], log);
  return members;
}

/** What changed for other people when an account was deleted, so they can be told. */
export interface AccountDeletion {
  sessionIds: string[];
  /** Rooms the user owned: deleted with everything in them. */
  ownedRooms: { chatId: string; memberIds: string[] }[];
  /** Other chats the user was in (rooms they didn't own, DMs) that remain. */
  leftChats: { chatId: string; memberIds: string[] }[];
  friendIds: string[];
}

/**
 * R10 in one transaction:
 *  - rooms the user OWNS are deleted (with messages and files);
 *  - memberships, friendships, friend requests, user bans (both ways), room
 *    bans and invitations go (FK cascades on the user row);
 *  - their messages elsewhere stay with author = null, "deleted user" (Q5);
 *    files they uploaded there stay with that room;
 *  - DMs keep their history for the other person (dm_user_* set null); a DM
 *    nobody is left in is deleted;
 *  - sessions and the user row go.
 */
export async function deleteAccount(
  db: Db,
  userId: string,
  filesDir: string,
  log: FastifyBaseLogger,
): Promise<AccountDeletion> {
  const { result, deletedChatIds } = await db.transaction(async (tx) => {
    const sessionIds = (
      await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))
    ).map((r) => r.id);

    // Every chat I'm in, with its other members (to tell them afterwards).
    const mine = await tx
      .select({ chatId: chatMembers.chatId, ownerId: chats.ownerId })
      .from(chatMembers)
      .innerJoin(chats, eq(chats.id, chatMembers.chatId))
      .where(eq(chatMembers.userId, userId));
    const chatIds = mine.map((c) => c.chatId);
    const others = chatIds.length
      ? await tx
          .select({ chatId: chatMembers.chatId, userId: chatMembers.userId })
          .from(chatMembers)
          .where(and(inArray(chatMembers.chatId, chatIds), ne(chatMembers.userId, userId)))
      : [];
    const membersOf = (id: string) => others.filter((o) => o.chatId === id).map((o) => o.userId);

    const friendIds = (
      await tx
        .select({ a: friendships.userA, b: friendships.userB })
        .from(friendships)
        .where(or(eq(friendships.userA, userId), eq(friendships.userB, userId)))
    ).map((r) => (r.a === userId ? r.b : r.a));

    // Owned rooms (and only those, R10). Rooms I'm merely admin of stay.
    const owned = await tx
      .delete(chats)
      .where(eq(chats.ownerId, userId))
      .returning({ id: chats.id });
    const ownedIds = new Set(owned.map((r) => r.id));

    // Q5: keep my messages elsewhere as "deleted user". The FK would do it
    // too; doing it explicitly keeps the rule visible here.
    await tx.update(messages).set({ authorId: null }).where(eq(messages.authorId, userId));

    // Cascades: memberships, friendships, requests, user bans, room bans,
    // invitations, sessions; sets null on dm_user_*, uploader, banned_by, invited_by.
    await tx.delete(users).where(eq(users.id, userId));

    // A DM nobody is left in (the other side was already deleted) goes too.
    const emptyDms = await tx
      .delete(chats)
      .where(
        and(
          eq(chats.kind, 'dm'),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(chatMembers)
              .where(eq(chatMembers.chatId, chats.id)),
          ),
        ),
      )
      .returning({ id: chats.id });

    return {
      result: {
        sessionIds,
        ownedRooms: mine
          .filter((c) => ownedIds.has(c.chatId))
          .map((c) => ({ chatId: c.chatId, memberIds: membersOf(c.chatId) })),
        leftChats: mine
          .filter((c) => !ownedIds.has(c.chatId) && membersOf(c.chatId).length > 0)
          .map((c) => ({ chatId: c.chatId, memberIds: membersOf(c.chatId) })),
        friendIds,
      },
      deletedChatIds: [...ownedIds, ...emptyDms.map((r) => r.id)],
    };
  });

  await removeChatDirs(filesDir, deletedChatIds, log);
  return result;
}
