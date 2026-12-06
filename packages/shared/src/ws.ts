import { z } from 'zod';
import { PublicUser } from './auth.js';
import { Message } from './chat.js';
import { FriendRequest } from './friends.js';
import { PresenceStatus } from './presence.js';

export const WS_PATH = '/ws';

/** Application close codes (4000–4999 range is free for apps). */
export const WsCloseCode = {
  /** The session was signed out or revoked. Don't reconnect; re-check /me. */
  SessionEnded: 4001,
} as const;

// ---- client → server ----

export const ClientEvent = z.discriminatedUnion('type', [
  /** User input or focus in this tab. Throttle to about once every 10 s. */
  z.object({ type: z.literal('activity') }),
  z.object({ type: z.literal('typing'), chatId: z.string().uuid() }),
]);
export type ClientEvent = z.infer<typeof ClientEvent>;

// ---- server → client ----

export const ServerEvent = z.discriminatedUnion('type', [
  /** First event on every connection. */
  z.object({ type: z.literal('hello'), user: PublicUser }),
  /** A message was saved in a chat this user can read. */
  z.object({ type: z.literal('message.new'), message: Message }),
  /** A message's text (or file comment) was edited. */
  z.object({ type: z.literal('message.edited'), message: Message }),
  /** A message was deleted; replies to it now show "message deleted". */
  z.object({
    type: z.literal('message.deleted'),
    chatId: z.string().uuid(),
    messageId: z.number().int(),
  }),
  /** A user's presence changed (R3). Sent only on change. */
  z.object({
    type: z.literal('presence'),
    userId: z.string().uuid(),
    status: PresenceStatus,
  }),
  /**
   * Something about a chat's membership or settings changed; clients refetch
   * the affected lists. Sent to the chat's members and to the user concerned
   * (`userId`): joined/left/role_changed/banned/unbanned name the member, invited/
   * invite_revoked/invite_declined the invitee, room_updated and room_deleted
   * the owner (room_deleted goes to everyone who was a member).
   */
  z.object({
    type: z.literal('membership'),
    chatId: z.string().uuid(),
    userId: z.string().uuid(),
    change: z.enum([
      'joined',
      'left',
      'invited',
      'invite_declined',
      'invite_revoked',
      'role_changed',
      'room_updated',
      'banned',
      'unbanned',
      'room_deleted',
    ]),
  }),
  /** You read a chat (in any tab): clear its badge everywhere. */
  z.object({
    type: z.literal('chat.read'),
    chatId: z.string().uuid(),
    lastReadMessageId: z.number().int().nullable(),
  }),
  /** Someone sent you a friend request. */
  z.object({ type: z.literal('friend.request'), request: FriendRequest }),
  /**
   * Your relationship with `userId` changed. Refetch contacts and chats (a DM
   * may have become writable or read-only). A blocked user gets `removed`, not
   * `blocked`: who blocked you stays private.
   */
  z.object({
    type: z.literal('friend.update'),
    userId: z.string().uuid(),
    change: z.enum([
      'requested',
      'accepted',
      'declined',
      'cancelled',
      'removed',
      'blocked',
      'unblocked',
    ]),
  }),
  /** A client event was rejected. The connection stays open. */
  z.object({ type: z.literal('error'), error: z.string(), message: z.string().optional() }),
]);
export type ServerEvent = z.infer<typeof ServerEvent>;
