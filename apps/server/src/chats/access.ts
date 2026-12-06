import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  chatMembers,
  chats,
  messages,
  roomBans,
  roomInvites,
  type ChatRow,
  type MemberRole,
  type UserRow,
} from '../db/schema.js';
import { HttpError } from '../http/errors.js';
import { canMessage, dmPeerId } from './social.js';

/*
 * Every chat permission check goes through these helpers (CLAUDE.md, DESIGN.md §8).
 * A chat the user can't see is reported as not found, so ids of private rooms
 * don't leak. Step 8 adds the admin actions; step 10 adds the DM rules (R4, R5).
 */

const notFound = () => new HttpError(404, 'chat_not_found', 'Chat not found');

export interface ChatAccess {
  chat: ChatRow;
  role: MemberRole;
}

async function loadChat(db: Db, chatId: string): Promise<ChatRow | undefined> {
  const [chat] = await db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
  return chat;
}

export async function roleIn(db: Db, chatId: string, userId: string): Promise<MemberRole | null> {
  const [row] = await db
    .select({ role: chatMembers.role })
    .from(chatMembers)
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)))
    .limit(1);
  return row?.role ?? null;
}

async function exists(
  db: Db,
  table: typeof roomBans | typeof roomInvites,
  chatId: string,
  userId: string,
) {
  const [row] = await db
    .select({ chatId: table.chatId })
    .from(table)
    .where(and(eq(table.chatId, chatId), eq(table.userId, userId)))
    .limit(1);
  return !!row;
}

export const isBannedFromRoom = (db: Db, chatId: string, userId: string) =>
  exists(db, roomBans, chatId, userId);
export const isInvitedToRoom = (db: Db, chatId: string, userId: string) =>
  exists(db, roomInvites, chatId, userId);

/** Read history and the member list: members only (§8). */
export async function assertCanReadChat(
  db: Db,
  user: UserRow,
  chatId: string,
): Promise<ChatAccess> {
  const chat = await loadChat(db, chatId);
  if (!chat) throw notFound();
  const role = await roleIn(db, chat.id, user.id);
  if (!role) throw notFound();
  return { chat, role };
}

/**
 * Post in a chat: members of a room; in a DM, only while R4 holds (friends,
 * no ban either way). A frozen DM stays readable (R5) but not writable.
 */
export async function assertCanPostInChat(
  db: Db,
  user: UserRow,
  chatId: string,
): Promise<ChatAccess> {
  const access = await assertCanReadChat(db, user, chatId);
  if (access.chat.kind === 'dm') {
    const peer = dmPeerId(access.chat, user.id);
    if (!peer || !(await canMessage(db, user.id, peer))) {
      throw new HttpError(403, 'dm_read_only', 'You can no longer message this user');
    }
  }
  return access;
}

/**
 * Join a room. Public: anyone not banned (R7). Private: only with a pending
 * invitation; without one the room is reported as not found.
 * Returns `alreadyMember` instead of failing so joining twice is harmless.
 */
export async function assertCanJoinRoom(
  db: Db,
  user: UserRow,
  chatId: string,
): Promise<{ chat: ChatRow; alreadyMember: boolean }> {
  const chat = await loadChat(db, chatId);
  if (!chat || chat.kind !== 'room') throw notFound();
  if (await roleIn(db, chat.id, user.id)) return { chat, alreadyMember: true };

  const invited = chat.visibility === 'private' && (await isInvitedToRoom(db, chat.id, user.id));
  if (chat.visibility === 'private' && !invited) throw notFound();
  if (await isBannedFromRoom(db, chat.id, user.id)) {
    throw new HttpError(403, 'banned_from_room', 'You are banned from this room');
  }
  return { chat, alreadyMember: false };
}

/** Any member may leave, except the owner (R6: they can only delete the room). */
export async function assertCanLeaveRoom(
  db: Db,
  user: UserRow,
  chatId: string,
): Promise<ChatAccess> {
  const access = await assertCanReadChat(db, user, chatId);
  if (access.chat.kind !== 'room') throw notFound();
  if (access.role === 'owner') {
    throw new HttpError(
      403,
      'owner_cannot_leave',
      'The owner cannot leave; delete the room instead',
    );
  }
  return access;
}

/** Invite to a private room: any member (§8, Q4). Public rooms need no invitation. */
export async function assertCanInviteToRoom(
  db: Db,
  user: UserRow,
  chatId: string,
): Promise<ChatAccess> {
  const access = await assertCanReadChat(db, user, chatId);
  if (access.chat.kind !== 'room') throw notFound();
  if (access.chat.visibility !== 'private') {
    throw new HttpError(400, 'room_is_public', 'Public rooms need no invitation');
  }
  return access;
}

const forbidden = (message: string) => new HttpError(403, 'forbidden', message);
const RANK: Record<MemberRole, number> = { member: 0, admin: 1, owner: 2 };

/**
 * Room management (§8). Non-members get 404 like everywhere else; members
 * below `minRole` get 403, since they can already see the room.
 */
export async function assertCanManageRoom(
  db: Db,
  user: UserRow,
  chatId: string,
  minRole: 'admin' | 'owner',
): Promise<ChatAccess> {
  const access = await assertCanReadChat(db, user, chatId);
  if (access.chat.kind !== 'room') throw notFound();
  if (RANK[access.role] < RANK[minRole]) {
    throw forbidden(minRole === 'owner' ? 'Only the owner can do this' : 'Only admins can do this');
  }
  return access;
}

/** Grant admin: owner or admin (§8, Q3) to a plain member. */
export async function assertCanGrantAdmin(
  db: Db,
  user: UserRow,
  chatId: string,
  targetId: string,
): Promise<ChatAccess> {
  const access = await assertCanManageRoom(db, user, chatId, 'admin');
  const target = await roleIn(db, chatId, targetId);
  if (!target) throw new HttpError(404, 'not_a_member', 'That user is not in the room');
  if (target !== 'member')
    throw new HttpError(409, 'already_admin', 'That user is already an admin');
  return access;
}

/** Remove admin status: owner or admin, never from the owner (R6). An admin may step down. */
export async function assertCanRevokeAdmin(
  db: Db,
  user: UserRow,
  chatId: string,
  targetId: string,
): Promise<ChatAccess> {
  const access = await assertCanManageRoom(db, user, chatId, 'admin');
  const target = await roleIn(db, chatId, targetId);
  if (!target) throw new HttpError(404, 'not_a_member', 'That user is not in the room');
  if (target === 'owner') throw forbidden('The owner is always an admin');
  if (target !== 'admin') throw new HttpError(409, 'not_admin', 'That user is not an admin');
  return access;
}

/**
 * Remove (= ban) a member (§8, R7). Admins may ban plain members only; only
 * the owner may ban an admin (Q2). Nobody can ban the owner (R6).
 */
export async function assertCanBanFromRoom(
  db: Db,
  user: UserRow,
  chatId: string,
  targetId: string,
): Promise<ChatAccess> {
  const access = await assertCanManageRoom(db, user, chatId, 'admin');
  const target = await roleIn(db, chatId, targetId);
  if (!target) throw new HttpError(404, 'not_a_member', 'That user is not in the room');
  if (target === 'owner') throw forbidden('The owner cannot be removed');
  if (target === 'admin' && access.role !== 'owner') {
    throw forbidden('Only the owner can remove an admin');
  }
  return access;
}

// ---- messages (DESIGN.md §7, §8) ----

const messageNotFound = () => new HttpError(404, 'message_not_found', 'Message not found');

/** The message, if the user can still read its chat; otherwise 404 (ids don't leak). */
async function readableMessage(db: Db, user: UserRow, messageId: number) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!row) throw messageNotFound();
  let access: ChatAccess;
  try {
    access = await assertCanReadChat(db, user, row.chatId);
  } catch (err) {
    if (err instanceof HttpError && err.statusCode === 404) throw messageNotFound();
    throw err;
  }
  return { row, access };
}

/**
 * Edit: the author only, while they may still post there (a frozen DM is
 * read-only, R5). Admins can delete others' messages but never rewrite them.
 */
export async function assertCanEditMessage(db: Db, user: UserRow, messageId: number) {
  const { row, access } = await readableMessage(db, user, messageId);
  if (row.authorId !== user.id) throw forbidden('Only the author can edit a message');
  await assertCanPostInChat(db, user, row.chatId);
  return { row, chat: access.chat };
}

/**
 * Delete: the author (while they may still post: frozen DMs are read-only,
 * R5), or a room's admin/owner for any message (§8). Never an "admin" in a DM:
 * DMs have no admins (§7).
 */
export async function assertCanDeleteMessage(db: Db, user: UserRow, messageId: number) {
  const { row, access } = await readableMessage(db, user, messageId);
  if (row.authorId === user.id) {
    await assertCanPostInChat(db, user, row.chatId);
  } else if (access.chat.kind !== 'room' || RANK[access.role] < RANK.admin) {
    throw forbidden('Only the author or a room admin can delete this message');
  }
  return { row, chat: access.chat };
}
