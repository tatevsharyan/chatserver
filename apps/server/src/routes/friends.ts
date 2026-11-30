import {
  RequestIdParams,
  SendFriendRequest,
  UserIdParams,
  type ChatResponse,
  type FriendsResponse,
  type SendFriendRequestResponse,
  type ServerEvent,
} from '@chat/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import { publishToChat } from '../chats/fanout.js';
import { dmInfo, findUserByUsername, toChatSummary } from '../chats/rooms.js';
import {
  acceptFriendRequest,
  blockUser,
  contactsOf,
  dropFriendRequest,
  getOrCreateDm,
  removeFriend,
  sendFriendRequest,
  unblockUser,
} from '../chats/social.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import type { PresenceTracker } from '../realtime/presence.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

type FriendChange = Extract<ServerEvent, { type: 'friend.update' }>['change'];

/** Friends, friend requests, user bans and DMs (DESIGN.md §10, R4, R5). */
export function friendRoutes(
  app: FastifyInstance,
  db: Db,
  registry: ConnectionRegistry,
  presence: PresenceTracker,
): void {
  /** Tells `to` (all tabs) that their relationship with `about` changed. */
  const update = (to: string, about: string, change: FriendChange) =>
    registry.sendToUser(to, { type: 'friend.update', userId: about, change });

  const userById = async (id: string) => {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    if (!user) throw new HttpError(404, 'user_not_found', 'No such user');
    return user;
  };

  app.get('/friends', { preHandler: requireAuth }, async (request): Promise<FriendsResponse> => {
    return contactsOf(db, authOf(request).user.id, presence);
  });

  app.post('/friend-requests', { preHandler: requireAuth }, async (request, reply) => {
    const { username, text } = parse(SendFriendRequest, request.body);
    const { user } = authOf(request);
    const target = await findUserByUsername(db, username);
    if (!target) throw new HttpError(404, 'user_not_found', 'No user with that username');

    const outcome = await sendFriendRequest(db, user, target, text);
    if (outcome.result === 'requested') {
      registry.sendToUser(target.id, { type: 'friend.request', request: outcome.request });
      update(user.id, target.id, 'requested'); // my other tabs
    } else {
      update(user.id, target.id, 'accepted');
      update(target.id, user.id, 'accepted');
    }
    const res: SendFriendRequestResponse = { result: outcome.result };
    return reply.code(outcome.result === 'requested' ? 201 : 200).send(res);
  });

  app.post('/friend-requests/:id/accept', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(RequestIdParams, request.params);
    const me = authOf(request).user.id;
    const sender = await acceptFriendRequest(db, id, me);
    update(me, sender, 'accepted');
    update(sender, me, 'accepted');
    return reply.code(204).send();
  });

  app.post('/friend-requests/:id/decline', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(RequestIdParams, request.params);
    const me = authOf(request).user.id;
    const sender = await dropFriendRequest(db, id, me, 'to');
    update(me, sender, 'declined');
    update(sender, me, 'declined');
    return reply.code(204).send();
  });

  /** The sender withdraws their request. */
  app.delete('/friend-requests/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(RequestIdParams, request.params);
    const me = authOf(request).user.id;
    const recipient = await dropFriendRequest(db, id, me, 'from');
    update(me, recipient, 'cancelled');
    update(recipient, me, 'cancelled');
    return reply.code(204).send();
  });

  app.delete('/friends/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = parse(UserIdParams, request.params);
    const me = authOf(request).user.id;
    await removeFriend(db, me, userId);
    update(me, userId, 'removed');
    update(userId, me, 'removed');
    return reply.code(204).send();
  });

  /** User ban (R5): ends the friendship; the DM stays readable but read-only. */
  app.post('/bans/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = parse(UserIdParams, request.params);
    const me = authOf(request).user.id;
    await userById(userId);
    await blockUser(db, me, userId);
    update(me, userId, 'blocked');
    // Quiet for the blocked user: to them it looks like an unfriend.
    update(userId, me, 'removed');
    return reply.code(204).send();
  });

  app.delete('/bans/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = parse(UserIdParams, request.params);
    const me = authOf(request).user.id;
    await unblockUser(db, me, userId);
    update(me, userId, 'unblocked');
    return reply.code(204).send();
  });

  /** Get or create the DM with a user (R4 for new ones; existing ones always open, R5). */
  app.post('/dms/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = parse(UserIdParams, request.params);
    const me = authOf(request).user.id;
    await userById(userId);
    const { chat, created } = await getOrCreateDm(db, me, userId);
    if (created) {
      await publishToChat(db, registry, chat.id, {
        type: 'membership',
        chatId: chat.id,
        userId: me,
        change: 'joined',
      });
    }
    const res: ChatResponse = { chat: toChatSummary(chat, 'member', await dmInfo(db, chat, me)) };
    return reply.code(created ? 201 : 200).send(res);
  });
}
