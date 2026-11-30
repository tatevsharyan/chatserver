import type { Friend, FriendRequest, FriendsResponse, UserRef } from '@chat/shared';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { uniqueViolation } from '../db/errors.js';
import {
  chatMembers,
  chats,
  friendRequests,
  friendships,
  userBans,
  users,
  type ChatRow,
  type UserRow,
} from '../db/schema.js';
import { HttpError } from '../http/errors.js';
import type { PresenceTracker } from '../realtime/presence.js';

/*
 * Friends, user bans and DMs (DESIGN.md §4, R4, R5). Friendship and DM rows
 * store the pair ordered (a < b). Lowercase UUID strings compare the same way
 * in JS and Postgres, so ordering here matches the CHECK constraints.
 */

export const ordered = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

const friendshipOf = (x: string, y: string) => {
  const [a, b] = ordered(x, y);
  return and(eq(friendships.userA, a), eq(friendships.userB, b));
};

export async function areFriends(db: Db, x: string, y: string): Promise<boolean> {
  const [row] = await db
    .select({ a: friendships.userA })
    .from(friendships)
    .where(friendshipOf(x, y));
  return !!row;
}

/** True if either user has banned the other (R4). */
export async function bannedEitherWay(db: Db, x: string, y: string): Promise<boolean> {
  const [row] = await db
    .select({ a: userBans.blockerId })
    .from(userBans)
    .where(
      or(
        and(eq(userBans.blockerId, x), eq(userBans.blockedId, y)),
        and(eq(userBans.blockerId, y), eq(userBans.blockedId, x)),
      ),
    )
    .limit(1);
  return !!row;
}

/** R4: a DM is writable only between friends with no ban in either direction. */
export async function canMessage(db: Db, x: string, y: string): Promise<boolean> {
  return (await areFriends(db, x, y)) && !(await bannedEitherWay(db, x, y));
}

/** The other person in a DM, or null if their account is gone. */
export function dmPeerId(chat: ChatRow, me: string): string | null {
  return chat.dmUserA === me ? chat.dmUserB : chat.dmUserA;
}

// ---- requests ----

export async function sendFriendRequest(
  db: Db,
  from: UserRow,
  to: UserRow,
  text: string | null,
): Promise<{ result: 'requested'; request: FriendRequest } | { result: 'accepted' }> {
  if (from.id === to.id) throw new HttpError(400, 'cannot_friend_self', 'That is you');
  if (await areFriends(db, from.id, to.id)) {
    throw new HttpError(409, 'already_friends', 'You are already friends');
  }
  // Generic on purpose: don't tell the sender they were blocked.
  if (await bannedEitherWay(db, from.id, to.id)) {
    throw new HttpError(
      403,
      'cannot_send_request',
      'You cannot send a friend request to this user',
    );
  }
  // They already asked me: that's a yes.
  const [theirs] = await db
    .select({ id: friendRequests.id })
    .from(friendRequests)
    .where(and(eq(friendRequests.fromId, to.id), eq(friendRequests.toId, from.id)));
  if (theirs) {
    await makeFriends(db, from.id, to.id);
    return { result: 'accepted' };
  }
  try {
    const [row] = await db
      .insert(friendRequests)
      .values({ fromId: from.id, toId: to.id, text })
      .returning();
    return {
      result: 'requested',
      request: {
        id: row!.id,
        user: { id: from.id, username: from.username },
        text: row!.text,
        createdAt: row!.createdAt.toISOString(),
      },
    };
  } catch (err) {
    if (uniqueViolation(err) === null) throw err;
    throw new HttpError(409, 'request_pending', 'You already sent this user a request');
  }
}

/** Friendship plus cleanup of requests in both directions, atomically. */
async function makeFriends(db: Db, x: string, y: string): Promise<void> {
  const [a, b] = ordered(x, y);
  await db.transaction(async (tx) => {
    await tx
      .delete(friendRequests)
      .where(
        or(
          and(eq(friendRequests.fromId, x), eq(friendRequests.toId, y)),
          and(eq(friendRequests.fromId, y), eq(friendRequests.toId, x)),
        ),
      );
    await tx.insert(friendships).values({ userA: a, userB: b }).onConflictDoNothing();
  });
}

const requestNotFound = () => new HttpError(404, 'request_not_found', 'No such friend request');

/** Recipient accepts. Returns the sender's id. */
export async function acceptFriendRequest(db: Db, requestId: string, me: string): Promise<string> {
  const [req] = await db
    .select()
    .from(friendRequests)
    .where(and(eq(friendRequests.id, requestId), eq(friendRequests.toId, me)));
  if (!req) throw requestNotFound();
  await makeFriends(db, req.fromId, me);
  return req.fromId;
}

/** Recipient declines (`by: 'to'`) or sender cancels (`by: 'from'`). Returns the other person. */
export async function dropFriendRequest(
  db: Db,
  requestId: string,
  me: string,
  by: 'to' | 'from',
): Promise<string> {
  const mine = by === 'to' ? eq(friendRequests.toId, me) : eq(friendRequests.fromId, me);
  const [req] = await db
    .delete(friendRequests)
    .where(and(eq(friendRequests.id, requestId), mine))
    .returning();
  if (!req) throw requestNotFound();
  return by === 'to' ? req.fromId : req.toId;
}

export async function removeFriend(db: Db, me: string, other: string): Promise<void> {
  const rows = await db.delete(friendships).where(friendshipOf(me, other)).returning();
  if (rows.length === 0) throw new HttpError(404, 'not_friends', 'You are not friends');
}

// ---- user bans ----

/** R5: the ban ends the friendship and any pending requests, atomically. */
export async function blockUser(db: Db, me: string, other: string): Promise<void> {
  if (me === other) throw new HttpError(400, 'cannot_block_self', 'That is you');
  await db.transaction(async (tx) => {
    await tx.insert(userBans).values({ blockerId: me, blockedId: other }).onConflictDoNothing();
    await tx.delete(friendships).where(friendshipOf(me, other));
    await tx
      .delete(friendRequests)
      .where(
        or(
          and(eq(friendRequests.fromId, me), eq(friendRequests.toId, other)),
          and(eq(friendRequests.fromId, other), eq(friendRequests.toId, me)),
        ),
      );
  });
}

/** Lifts my ban. The friendship does not come back. */
export async function unblockUser(db: Db, me: string, other: string): Promise<void> {
  const rows = await db
    .delete(userBans)
    .where(and(eq(userBans.blockerId, me), eq(userBans.blockedId, other)))
    .returning();
  if (rows.length === 0) throw new HttpError(404, 'not_blocked', 'That user is not blocked');
}

// ---- views ----

export async function friendIdsOf(db: Db, me: string): Promise<string[]> {
  const rows = await db
    .select({ a: friendships.userA, b: friendships.userB })
    .from(friendships)
    .where(or(eq(friendships.userA, me), eq(friendships.userB, me)));
  return rows.map((r) => (r.a === me ? r.b : r.a));
}

/** Contacts page and sidebar: friends with presence and DM, requests both ways, my blocks. */
export async function contactsOf(
  db: Db,
  me: string,
  presence: PresenceTracker,
): Promise<FriendsResponse> {
  const ids = await friendIdsOf(db, me);
  const friendRows = ids.length
    ? await db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(inArray(users.id, ids))
        .orderBy(asc(sql`lower(${users.username})`))
    : [];

  const dms = await db
    .select({ id: chats.id, a: chats.dmUserA, b: chats.dmUserB })
    .from(chats)
    .where(and(eq(chats.kind, 'dm'), or(eq(chats.dmUserA, me), eq(chats.dmUserB, me))));
  const dmWith = new Map(dms.map((d) => [d.a === me ? d.b : d.a, d.id]));

  const friends: Friend[] = friendRows.map((user) => ({
    user,
    status: presence.statusOf(user.id),
    dmChatId: dmWith.get(user.id) ?? null,
  }));

  const requestRows = (dir: 'incoming' | 'outgoing') =>
    db
      .select({
        id: friendRequests.id,
        text: friendRequests.text,
        createdAt: friendRequests.createdAt,
        userId: users.id,
        username: users.username,
      })
      .from(friendRequests)
      .innerJoin(
        users,
        eq(users.id, dir === 'incoming' ? friendRequests.fromId : friendRequests.toId),
      )
      .where(eq(dir === 'incoming' ? friendRequests.toId : friendRequests.fromId, me))
      .orderBy(asc(friendRequests.createdAt));
  const toRequest = (r: Awaited<ReturnType<typeof requestRows>>[number]): FriendRequest => ({
    id: r.id,
    user: { id: r.userId, username: r.username },
    text: r.text,
    createdAt: r.createdAt.toISOString(),
  });

  const blocked: UserRef[] = await db
    .select({ id: users.id, username: users.username })
    .from(userBans)
    .innerJoin(users, eq(users.id, userBans.blockedId))
    .where(eq(userBans.blockerId, me))
    .orderBy(asc(sql`lower(${users.username})`));

  return {
    friends,
    incoming: (await requestRows('incoming')).map(toRequest),
    outgoing: (await requestRows('outgoing')).map(toRequest),
    blocked,
  };
}

// ---- DMs ----

/**
 * The DM between me and `other`. An existing DM always opens, read-only if
 * R4 no longer holds (R5). A new one needs R4: friends, no ban either way.
 * Returns the chat and whether it was just created.
 */
export async function getOrCreateDm(
  db: Db,
  me: string,
  other: string,
): Promise<{ chat: ChatRow; created: boolean }> {
  if (me === other) throw new HttpError(400, 'cannot_dm_self', 'That is you');
  const [a, b] = ordered(me, other);
  const find = async () => {
    const [chat] = await db
      .select()
      .from(chats)
      .where(and(eq(chats.dmUserA, a), eq(chats.dmUserB, b)));
    return chat;
  };
  const existing = await find();
  if (existing) return { chat: existing, created: false };

  if (!(await canMessage(db, me, other))) {
    throw new HttpError(403, 'not_friends', 'You can only message friends');
  }
  try {
    const chat = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(chats)
        .values({ kind: 'dm', dmUserA: a, dmUserB: b })
        .returning();
      await tx.insert(chatMembers).values([
        { chatId: row!.id, userId: a, role: 'member' },
        { chatId: row!.id, userId: b, role: 'member' },
      ]);
      return row!;
    });
    return { chat, created: true };
  } catch (err) {
    // Both opened it at the same moment: use theirs.
    if (uniqueViolation(err) === null) throw err;
    return { chat: (await find())!, created: false };
  }
}
