import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Stored lowercased by the API layer.
    email: text('email').notNull(),
    // Immutable after registration (R1). Unique regardless of case.
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('users_email_key').on(t.email),
    uniqueIndex('users_username_lower_key').on(sql`lower(${t.username})`),
  ],
);

export type UserRow = typeof users.$inferSelect;

/** One row per signed-in browser (DESIGN.md §5). Only the token's hash is stored. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    // "Keep me signed in": decides the TTL used when the session is extended.
    remember: boolean('remember').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_key').on(t.tokenHash),
    index('sessions_user_id_idx').on(t.userId),
  ],
);

export type SessionRow = typeof sessions.$inferSelect;

/**
 * One-time password reset tokens (DESIGN.md §5): only the hash is stored,
 * valid for an hour. A used token keeps its row (used_at set), which also
 * dates the last request for the once-a-minute limit.
 */
export const passwordResets = pgTable(
  'password_resets',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [index('password_resets_user_id_idx').on(t.userId)],
);

export const chatKind = pgEnum('chat_kind', ['room', 'dm']);
export const roomVisibility = pgEnum('room_visibility', ['public', 'private']);

/**
 * Rooms and DMs share one table, so messages, attachments, unread counts and
 * history are written once (DESIGN.md §4). DM columns arrive with step 10.
 */
export const chats = pgTable(
  'chats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: chatKind('kind').notNull(),
    // Rooms only.
    name: text('name'),
    description: text('description'),
    visibility: roomVisibility('visibility'),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }),
    // DMs only: the two people, stored with dm_user_a < dm_user_b. Set null if
    // an account is deleted, so the other person keeps the history (Q5).
    dmUserA: uuid('dm_user_a').references(() => users.id, { onDelete: 'set null' }),
    dmUserB: uuid('dm_user_b').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Room names are unique regardless of case (R1).
    uniqueIndex('chats_name_lower_key').on(sql`lower(${t.name})`),
    // One DM per pair.
    uniqueIndex('chats_dm_pair_key').on(t.dmUserA, t.dmUserB),
    check(
      'chats_kind_columns',
      sql`(${t.kind} = 'room' and ${t.name} is not null and ${t.dmUserA} is null and ${t.dmUserB} is null)
       or (${t.kind} = 'dm' and ${t.name} is null and ${t.ownerId} is null and ${t.visibility} is null)`,
    ),
    check('chats_dm_order', sql`${t.dmUserA} < ${t.dmUserB}`),
  ],
);

export type ChatRow = typeof chats.$inferSelect;

export const memberRole = pgEnum('member_role', ['owner', 'admin', 'member']);

/** Who is in a chat. Read, post, fan-out and presence all follow this table. */
export const chatMembers = pgTable(
  'chat_members',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull(),
    // Unread counts (step 11). No FK: the message may be deleted.
    lastReadMessageId: bigint('last_read_message_id', { mode: 'number' }),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.userId] }),
    index('chat_members_user_id_idx').on(t.userId),
  ],
);

export type ChatMemberRow = typeof chatMembers.$inferSelect;
export type MemberRole = ChatMemberRow['role'];

/** Pending invitations to private rooms. Accepting = joining, which deletes the row. */
export const roomInvites = pgTable(
  'room_invites',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.userId] }),
    index('room_invites_user_id_idx').on(t.userId),
  ],
);

/** R7: a banned user can't (re)join. Managed in step 8; checked on join from step 6. */
export const roomBans = pgTable(
  'room_bans',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bannedBy: uuid('banned_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.userId] })],
);

export const messages = pgTable(
  'messages',
  {
    // bigint ids stay below 2^53, so 'number' mode is safe.
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    // NULL once the author's account is deleted.
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    // No foreign key on purpose: a reply keeps pointing at a deleted message,
    // so it can say "message deleted" (§7). Same-chat is checked on insert.
    replyToId: bigint('reply_to_id', { mode: 'number' }),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // History is paged by id within a chat, newest first.
  (t) => [index('messages_chat_id_id_idx').on(t.chatId, t.id.desc())],
);

export type MessageRow = typeof messages.$inferSelect;

/** Pending friend requests. Accepting turns one into a friendship row. */
export const friendRequests = pgTable(
  'friend_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fromId: uuid('from_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    toId: uuid('to_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text('text'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('friend_requests_pair_key').on(t.fromId, t.toId),
    index('friend_requests_to_id_idx').on(t.toId),
    check('friend_requests_not_self', sql`${t.fromId} <> ${t.toId}`),
  ],
);

/** One row per friendship, stored with user_a < user_b. */
export const friendships = pgTable(
  'friendships',
  {
    userA: uuid('user_a')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userB: uuid('user_b')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userA, t.userB] }),
    index('friendships_user_b_idx').on(t.userB),
    check('friendships_order', sql`${t.userA} < ${t.userB}`),
  ],
);

/** User-to-user bans (R4, R5). Directional: blocker → blocked. */
export const userBans = pgTable(
  'user_bans',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index('user_bans_blocked_id_idx').on(t.blockedId),
    check('user_bans_not_self', sql`${t.blockerId} <> ${t.blockedId}`),
  ],
);

/**
 * Files attached to messages (DESIGN.md §9). The bytes live on the files
 * volume at <FILES_DIR>/<chat_id>/<id>; `storage_path` is that path relative
 * to FILES_DIR. Rows go with their message and chat; the files on disk are
 * removed only with the chat (R9, step 14), never when access is lost (R8).
 */
export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: bigint('message_id', { mode: 'number' })
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    uploaderId: uuid('uploader_id').references(() => users.id, { onDelete: 'set null' }),
    originalName: text('original_name').notNull(),
    // Sniffed from the bytes, not taken from the client.
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    isImage: boolean('is_image').notNull(),
    comment: text('comment'),
    storagePath: text('storage_path').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attachments_message_id_idx').on(t.messageId),
    index('attachments_chat_id_idx').on(t.chatId),
  ],
);

export type AttachmentRow = typeof attachments.$inferSelect;
