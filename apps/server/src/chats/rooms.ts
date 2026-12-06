import type {
  ChatMember,
  ChatSummary,
  CreateRoomRequest,
  Invitation,
  RoomCatalogEntry,
  RoomBan,
  RoomInvite,
  UpdateRoomRequest,
} from '@chat/shared';
import { UNREAD_CAP } from '@chat/shared';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import { uniqueViolation } from '../db/errors.js';
import {
  chatMembers,
  chats,
  messages,
  roomBans,
  roomInvites,
  userBans,
  users,
  type ChatRow,
  type MemberRole,
  type UserRow,
} from '../db/schema.js';
import { HttpError } from '../http/errors.js';
import type { PresenceTracker } from '../realtime/presence.js';
import { canMessage, dmPeerId, friendIdsOf } from './social.js';

const CATALOG_LIMIT = 50;

const ROOM_NAME_TAKEN = () =>
  new HttpError(409, 'room_name_taken', 'A room with this name already exists');

/** My membership in a chat, as the summary needs it. */
export interface MemberView {
  role: MemberRole;
  unread: number;
  lastReadMessageId: number | null;
}

export function toChatSummary(
  chat: ChatRow,
  member: MemberView,
  dm: ChatSummary['dm'] = null,
): ChatSummary {
  return {
    id: chat.id,
    kind: chat.kind,
    name: chat.name,
    description: chat.description,
    visibility: chat.visibility,
    role: member.role,
    dm,
    unread: member.unread,
    lastReadMessageId: member.lastReadMessageId,
  };
}

/**
 * Unread = messages from others after my read marker, counted up to UNREAD_CAP
 * only, so a 10k-message room costs the same as a small one (index on
 * messages(chat_id, id DESC)). Must be used where chat_members and chats are
 * joined for `userId`.
 */
const unreadCount = (userId: string) => sql<number>`(
  select count(*)::int from (
    select 1 from ${messages}
    where ${messages.chatId} = ${chats.id}
      and ${messages.id} > coalesce(${chatMembers.lastReadMessageId}, 0)
      and ${messages.authorId} is distinct from ${userId}
    limit ${UNREAD_CAP}
  ) as unread
)`;

/** Summary of one chat for one member (role, unread, DM state). Undefined if not a member. */
export async function chatSummaryFor(
  db: Db,
  chatId: string,
  userId: string,
): Promise<ChatSummary | undefined> {
  const [row] = await db
    .select({
      chat: chats,
      role: chatMembers.role,
      lastReadMessageId: chatMembers.lastReadMessageId,
      unread: unreadCount(userId),
    })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
  if (!row) return undefined;
  const dm = row.chat.kind === 'dm' ? await dmInfo(db, row.chat, userId) : null;
  return toChatSummary(row.chat, row, dm);
}

/** Peer and R4/R5 write state of one DM, as seen by `me`. */
export async function dmInfo(db: Db, chat: ChatRow, me: string): Promise<ChatSummary['dm']> {
  const peerId = dmPeerId(chat, me);
  if (!peerId) return { peer: null, canPost: false };
  const [peer] = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(eq(users.id, peerId));
  return { peer: peer ?? null, canPost: !!peer && (await canMessage(db, me, peerId)) };
}

/**
 * The caller's rooms and DMs with unread counts (also how messages that came
 * in while offline show up on sign-in, R11). DMs carry the peer and whether
 * posting is allowed (R4/R5).
 */
export async function listMyChats(db: Db, userId: string): Promise<ChatSummary[]> {
  const rows = await db
    .select({
      chat: chats,
      role: chatMembers.role,
      lastReadMessageId: chatMembers.lastReadMessageId,
      unread: unreadCount(userId),
    })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(eq(chatMembers.userId, userId))
    .orderBy(asc(sql`lower(${chats.name})`));

  // DM peers, friends and bans in three queries, not three per DM.
  const peerIds = rows
    .filter((r) => r.chat.kind === 'dm')
    .map((r) => dmPeerId(r.chat, userId))
    .filter((id): id is string => !!id);
  const peers = new Map<string, { id: string; username: string }>();
  const banned = new Set<string>();
  let friends = new Set<string>();
  if (peerIds.length) {
    const found = await db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(inArray(users.id, peerIds));
    for (const p of found) peers.set(p.id, p);
    friends = new Set(await friendIdsOf(db, userId));
    const bans = await db
      .select({ blocker: userBans.blockerId, blocked: userBans.blockedId })
      .from(userBans)
      .where(or(eq(userBans.blockerId, userId), eq(userBans.blockedId, userId)));
    for (const b of bans) banned.add(b.blocker === userId ? b.blocked : b.blocker);
  }

  return rows.map(({ chat, ...member }) => {
    if (chat.kind !== 'dm') return toChatSummary(chat, member);
    const peerId = dmPeerId(chat, userId);
    const peer = (peerId && peers.get(peerId)) || null;
    const canPost = !!peer && friends.has(peer.id) && !banned.has(peer.id);
    return toChatSummary(chat, member, { peer, canPost });
  });
}

export async function createRoom(
  db: Db,
  owner: UserRow,
  input: z.output<typeof CreateRoomRequest>,
): Promise<ChatSummary> {
  try {
    return await db.transaction(async (tx) => {
      const [chat] = await tx
        .insert(chats)
        .values({
          kind: 'room',
          name: input.name,
          description: input.description,
          visibility: input.visibility,
          ownerId: owner.id,
        })
        .returning();
      await tx.insert(chatMembers).values({ chatId: chat!.id, userId: owner.id, role: 'owner' });
      return toChatSummary(chat!, { role: 'owner', unread: 0, lastReadMessageId: null });
    });
  } catch (err) {
    if (uniqueViolation(err) === null) throw err;
    throw ROOM_NAME_TAKEN();
  }
}

/** LIKE pattern for a literal substring. */
const containing = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Public rooms matching `q` in name or description, most members first. */
export async function searchPublicRooms(
  db: Db,
  userId: string,
  q: string | undefined,
): Promise<RoomCatalogEntry[]> {
  const memberCount = sql<number>`(select count(*)::int from ${chatMembers} where ${chatMembers.chatId} = ${chats.id})`;
  const joined = sql<boolean>`exists(select 1 from ${chatMembers} where ${chatMembers.chatId} = ${chats.id} and ${chatMembers.userId} = ${userId})`;
  const banned = sql<boolean>`exists(select 1 from ${roomBans} where ${roomBans.chatId} = ${chats.id} and ${roomBans.userId} = ${userId})`;
  const filters = [eq(chats.kind, 'room'), eq(chats.visibility, 'public')];
  if (q) {
    filters.push(or(ilike(chats.name, containing(q)), ilike(chats.description, containing(q)))!);
  }
  const rows = await db
    .select({
      id: chats.id,
      name: chats.name,
      description: chats.description,
      memberCount,
      joined,
      banned,
    })
    .from(chats)
    .where(and(...filters))
    .orderBy(desc(memberCount), asc(sql`lower(${chats.name})`))
    .limit(CATALOG_LIMIT);
  return rows.map((r) => ({ ...r, name: r.name ?? '' }));
}

/**
 * Adds the user as a plain member and consumes any invitation. The read
 * marker starts at the newest message: joining doesn't mean "99+" of history.
 */
export async function joinRoom(db: Db, chat: ChatRow, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(roomInvites)
      .where(and(eq(roomInvites.chatId, chat.id), eq(roomInvites.userId, userId)));
    await tx
      .insert(chatMembers)
      .values({
        chatId: chat.id,
        userId,
        role: 'member',
        lastReadMessageId: sql`(select max(${messages.id}) from ${messages} where ${messages.chatId} = ${chat.id})`,
      })
      .onConflictDoNothing();
  });
}

/**
 * Moves my read marker forward to `messageId` (or the newest message), never
 * backward and never past the chat's newest message. Returns the marker.
 */
export async function markRead(
  db: Db,
  chatId: string,
  userId: string,
  messageId: number | undefined,
): Promise<number | null> {
  const newest = sql`(select max(${messages.id}) from ${messages} where ${messages.chatId} = ${chatId})`;
  const target = messageId === undefined ? newest : sql`least(${messageId}, ${newest})`;
  const [row] = await db
    .update(chatMembers)
    .set({
      lastReadMessageId: sql`greatest(coalesce(${chatMembers.lastReadMessageId}, 0), coalesce(${target}, 0))`,
    })
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)))
    .returning({ lastReadMessageId: chatMembers.lastReadMessageId });
  // An empty chat leaves 0 behind; report it as "nothing read".
  return row?.lastReadMessageId || null;
}

export async function leaveRoom(db: Db, chatId: string, userId: string): Promise<void> {
  await db
    .delete(chatMembers)
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
}

export async function findUserByUsername(db: Db, username: string): Promise<UserRow | undefined> {
  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.username}) = lower(${username})`)
    .limit(1);
  return user;
}

/** Creates (or keeps) an invitation. Returns false if one was already pending. */
export async function createInvite(
  db: Db,
  chatId: string,
  userId: string,
  invitedBy: string,
): Promise<boolean> {
  const rows = await db
    .insert(roomInvites)
    .values({ chatId, userId, invitedBy })
    .onConflictDoNothing()
    .returning({ chatId: roomInvites.chatId });
  return rows.length > 0;
}

export async function listInvitations(db: Db, userId: string): Promise<Invitation[]> {
  const inviter = alias(users, 'inviter');
  const rows = await db
    .select({
      chat: chats,
      invite: roomInvites,
      inviterId: inviter.id,
      inviterName: inviter.username,
    })
    .from(roomInvites)
    .innerJoin(chats, eq(chats.id, roomInvites.chatId))
    .leftJoin(inviter, eq(inviter.id, roomInvites.invitedBy))
    .where(eq(roomInvites.userId, userId))
    .orderBy(desc(roomInvites.createdAt));
  return rows.map((r) => ({
    room: { id: r.chat.id, name: r.chat.name ?? '', description: r.chat.description },
    invitedBy: r.inviterId && r.inviterName ? { id: r.inviterId, username: r.inviterName } : null,
    createdAt: r.invite.createdAt.toISOString(),
  }));
}

/** Returns false if there was no such invitation. */
export async function deleteInvite(db: Db, chatId: string, userId: string): Promise<boolean> {
  const rows = await db
    .delete(roomInvites)
    .where(and(eq(roomInvites.chatId, chatId), eq(roomInvites.userId, userId)))
    .returning({ chatId: roomInvites.chatId });
  return rows.length > 0;
}

export async function memberIdsOf(db: Db, chatId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: chatMembers.userId })
    .from(chatMembers)
    .where(eq(chatMembers.chatId, chatId));
  return rows.map((r) => r.userId);
}

/** Members with role and live presence, by name. */
export async function listMembers(
  db: Db,
  chatId: string,
  presence: PresenceTracker,
): Promise<ChatMember[]> {
  const rows = await db
    .select({ id: users.id, username: users.username, role: chatMembers.role })
    .from(chatMembers)
    .innerJoin(users, eq(users.id, chatMembers.userId))
    .where(eq(chatMembers.chatId, chatId))
    .orderBy(asc(sql`lower(${users.username})`));
  return rows.map(({ role, ...user }) => ({ user, role, status: presence.statusOf(user.id) }));
}

/**
 * Everyone who should see this user's presence: members of any chat they
 * share (friends join the audience in step 10). Includes the user.
 */
export async function presenceAudience(db: Db, userId: string): Promise<string[]> {
  // Rooms only: a DM implies friendship while it's writable, and a frozen DM
  // (unfriended or banned, R5) must not keep leaking presence.
  const myRooms = db
    .select({ chatId: chatMembers.chatId })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(and(eq(chatMembers.userId, userId), eq(chats.kind, 'room')));
  const rows = await db
    .selectDistinct({ userId: chatMembers.userId })
    .from(chatMembers)
    .where(sql`${chatMembers.chatId} in ${myRooms}`);
  const ids = new Set(rows.map((r) => r.userId));
  for (const id of await friendIdsOf(db, userId)) ids.add(id);
  ids.add(userId);
  return [...ids];
}

/** Sets a member's role. Callers check permissions first (assertCan*Admin). */
export async function setRole(
  db: Db,
  chatId: string,
  userId: string,
  role: 'admin' | 'member',
): Promise<void> {
  await db
    .update(chatMembers)
    .set({ role })
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
}

/** Owner-only settings. Going public drops pending invitations (nobody needs them). */
export async function updateRoom(
  db: Db,
  chatId: string,
  patch: z.output<typeof UpdateRoomRequest>,
): Promise<ChatRow> {
  try {
    return await db.transaction(async (tx) => {
      const [chat] = await tx.update(chats).set(patch).where(eq(chats.id, chatId)).returning();
      if (patch.visibility === 'public') {
        await tx.delete(roomInvites).where(eq(roomInvites.chatId, chatId));
      }
      return chat!;
    });
  } catch (err) {
    if (uniqueViolation(err) === null) throw err;
    throw ROOM_NAME_TAKEN();
  }
}

/** Pending invitations of one room, newest first. */
export async function listRoomInvites(db: Db, chatId: string): Promise<RoomInvite[]> {
  const inviter = alias(users, 'inviter');
  const rows = await db
    .select({
      userId: users.id,
      username: users.username,
      createdAt: roomInvites.createdAt,
      inviterId: inviter.id,
      inviterName: inviter.username,
    })
    .from(roomInvites)
    .innerJoin(users, eq(users.id, roomInvites.userId))
    .leftJoin(inviter, eq(inviter.id, roomInvites.invitedBy))
    .where(eq(roomInvites.chatId, chatId))
    .orderBy(desc(roomInvites.createdAt));
  return rows.map((r) => ({
    user: { id: r.userId, username: r.username },
    invitedBy: r.inviterId && r.inviterName ? { id: r.inviterId, username: r.inviterName } : null,
    createdAt: r.createdAt.toISOString(),
  }));
}

/**
 * Removes a member and bans them (R7), in one transaction: membership (and
 * with it any admin role) goes, a pending invitation goes, the ban row stays
 * until an admin lifts it. Their messages stay. Callers check permissions
 * first (assertCanBanFromRoom).
 */
export async function banMember(
  db: Db,
  chatId: string,
  userId: string,
  bannedBy: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(chatMembers)
      .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
    await tx
      .delete(roomInvites)
      .where(and(eq(roomInvites.chatId, chatId), eq(roomInvites.userId, userId)));
    await tx.insert(roomBans).values({ chatId, userId, bannedBy }).onConflictDoNothing();
  });
}

/** Lifts a ban. Returns false if there was none. Does not re-add the user. */
export async function unban(db: Db, chatId: string, userId: string): Promise<boolean> {
  const rows = await db
    .delete(roomBans)
    .where(and(eq(roomBans.chatId, chatId), eq(roomBans.userId, userId)))
    .returning({ chatId: roomBans.chatId });
  return rows.length > 0;
}

/** Bans of one room with who banned, newest first. */
export async function listBans(db: Db, chatId: string): Promise<RoomBan[]> {
  const banner = alias(users, 'banner');
  const rows = await db
    .select({
      userId: users.id,
      username: users.username,
      createdAt: roomBans.createdAt,
      bannerId: banner.id,
      bannerName: banner.username,
    })
    .from(roomBans)
    .innerJoin(users, eq(users.id, roomBans.userId))
    .leftJoin(banner, eq(banner.id, roomBans.bannedBy))
    .where(eq(roomBans.chatId, chatId))
    .orderBy(desc(roomBans.createdAt));
  return rows.map((r) => ({
    user: { id: r.userId, username: r.username },
    bannedBy: r.bannerId && r.bannerName ? { id: r.bannerId, username: r.bannerName } : null,
    createdAt: r.createdAt.toISOString(),
  }));
}
