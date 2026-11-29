import {
  ChatIdParams,
  CreateRoomRequest,
  InviteRequest,
  RoomCatalogQuery,
  type ChatResponse,
  type InvitationsResponse,
  type RoomCatalogResponse,
} from '@chat/shared';
import type { FastifyInstance } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import {
  assertCanInviteToRoom,
  assertCanJoinRoom,
  assertCanLeaveRoom,
  isBannedFromRoom,
  roleIn,
} from '../chats/access.js';
import { publishToChat } from '../chats/fanout.js';
import {
  createInvite,
  createRoom,
  deleteInvite,
  findUserByUsername,
  joinRoom,
  leaveRoom,
  listInvitations,
  searchPublicRooms,
  toChatSummary,
} from '../chats/rooms.js';
import type { Db } from '../db/client.js';
import { HttpError, parse } from '../http/errors.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

export function roomRoutes(app: FastifyInstance, db: Db, registry: ConnectionRegistry): void {
  app.post('/rooms', { preHandler: requireAuth }, async (request, reply) => {
    const body = parse(CreateRoomRequest, request.body);
    const { user } = authOf(request);
    const chat = await createRoom(db, user, body);
    registry.sendToUser(user.id, {
      type: 'membership',
      chatId: chat.id,
      userId: user.id,
      change: 'joined',
    });
    const res: ChatResponse = { chat };
    return reply.code(201).send(res);
  });

  app.get(
    '/rooms/public',
    { preHandler: requireAuth },
    async (request): Promise<RoomCatalogResponse> => {
      const { q } = parse(RoomCatalogQuery, request.query);
      return { rooms: await searchPublicRooms(db, authOf(request).user.id, q) };
    },
  );

  app.post(
    '/rooms/:id/join',
    { preHandler: requireAuth },
    async (request): Promise<ChatResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const { user } = authOf(request);
      const { chat, alreadyMember } = await assertCanJoinRoom(db, user, id);
      if (!alreadyMember) {
        await joinRoom(db, chat, user.id);
        await publishToChat(db, registry, chat.id, {
          type: 'membership',
          chatId: chat.id,
          userId: user.id,
          change: 'joined',
        });
      }
      const role = (await roleIn(db, chat.id, user.id)) ?? 'member';
      return { chat: toChatSummary(chat, role) };
    },
  );

  app.post('/rooms/:id/leave', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const { user } = authOf(request);
    const { chat } = await assertCanLeaveRoom(db, user, id);
    await leaveRoom(db, chat.id, user.id);
    await publishToChat(
      db,
      registry,
      chat.id,
      { type: 'membership', chatId: chat.id, userId: user.id, change: 'left' },
      [user.id], // the leaver's other tabs
    );
    return reply.code(204).send();
  });

  app.post('/rooms/:id/invites', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const { username } = parse(InviteRequest, request.body);
    const { user } = authOf(request);
    const { chat } = await assertCanInviteToRoom(db, user, id);

    const target = await findUserByUsername(db, username);
    if (!target) throw new HttpError(404, 'user_not_found', 'No user with that username');
    if (await roleIn(db, chat.id, target.id)) {
      throw new HttpError(409, 'already_member', 'That user is already in the room');
    }
    // R7: the ban has to be lifted first (step 8), or the invitation is useless.
    if (await isBannedFromRoom(db, chat.id, target.id)) {
      throw new HttpError(409, 'user_banned', 'That user is banned from this room');
    }
    if (await createInvite(db, chat.id, target.id, user.id)) {
      registry.sendToUser(target.id, {
        type: 'membership',
        chatId: chat.id,
        userId: target.id,
        change: 'invited',
      });
    }
    return reply.code(204).send();
  });

  app.get(
    '/invites',
    { preHandler: requireAuth },
    async (request): Promise<InvitationsResponse> => {
      return { invitations: await listInvitations(db, authOf(request).user.id) };
    },
  );

  /** Decline an invitation (accepting is POST /rooms/:id/join). */
  app.delete('/invites/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const { user } = authOf(request);
    if (!(await deleteInvite(db, id, user.id))) {
      throw new HttpError(404, 'invitation_not_found', 'No such invitation');
    }
    registry.sendToUser(user.id, {
      type: 'membership',
      chatId: id,
      userId: user.id,
      change: 'invite_declined',
    });
    return reply.code(204).send();
  });
}
