import {
  ChatIdParams,
  CreateRoomRequest,
  InviteRequest,
  RoomCatalogQuery,
  RoomUserParams,
  UpdateRoomRequest,
  type ChatResponse,
  type InvitationsResponse,
  type RoomCatalogResponse,
  type RoomBansResponse,
  type RoomInvitesResponse,
  type ServerEvent,
} from '@chat/shared';
import type { FastifyInstance } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import {
  assertCanBanFromRoom,
  assertCanGrantAdmin,
  assertCanInviteToRoom,
  assertCanJoinRoom,
  assertCanLeaveRoom,
  assertCanManageRoom,
  assertCanRevokeAdmin,
  isBannedFromRoom,
  roleIn,
} from '../chats/access.js';
import { publishToChat } from '../chats/fanout.js';
import {
  banMember,
  chatSummaryFor,
  createInvite,
  createRoom,
  deleteInvite,
  findUserByUsername,
  joinRoom,
  leaveRoom,
  listBans,
  listInvitations,
  listRoomInvites,
  searchPublicRooms,
  setRole,
  unban,
  updateRoom,
} from '../chats/rooms.js';
import { deleteRoom } from '../chats/deletion.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { HttpError, parse } from '../http/errors.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

type MembershipChange = Extract<ServerEvent, { type: 'membership' }>['change'];

export function roomRoutes(
  app: FastifyInstance,
  db: Db,
  registry: ConnectionRegistry,
  config: Config,
): void {
  /** Tells the chat's members (and `userId`, member or not) after a committed change. */
  const announce = (chatId: string, userId: string, change: MembershipChange) =>
    publishToChat(db, registry, chatId, { type: 'membership', chatId, userId, change }, [userId]);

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
        await announce(chat.id, user.id, 'joined');
      }
      return { chat: (await chatSummaryFor(db, chat.id, user.id))! };
    },
  );

  app.post('/rooms/:id/leave', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const { user } = authOf(request);
    const { chat } = await assertCanLeaveRoom(db, user, id);
    await leaveRoom(db, chat.id, user.id);
    await announce(chat.id, user.id, 'left'); // reaches the leaver's other tabs too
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
      await announce(chat.id, target.id, 'invited');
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
    await announce(id, user.id, 'invite_declined');
    return reply.code(204).send();
  });

  // ---- management (§8) ----

  app.patch('/rooms/:id', { preHandler: requireAuth }, async (request): Promise<ChatResponse> => {
    const { id } = parse(ChatIdParams, request.params);
    const patch = parse(UpdateRoomRequest, request.body);
    const { user } = authOf(request);
    const { chat } = await assertCanManageRoom(db, user, id, 'owner');
    await updateRoom(db, chat.id, patch);
    await announce(chat.id, user.id, 'room_updated');
    return { chat: (await chatSummaryFor(db, chat.id, user.id))! };
  });

  /** Owner only (§8). Messages, files (disk too) and memberships all go (R9). */
  app.delete('/rooms/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const { user } = authOf(request);
    const { chat } = await assertCanManageRoom(db, user, id, 'owner');
    const members = await deleteRoom(db, chat.id, config.FILES_DIR, request.log);
    for (const memberId of members) {
      registry.sendToUser(memberId, {
        type: 'membership',
        chatId: chat.id,
        userId: user.id,
        change: 'room_deleted',
      });
    }
    return reply.code(204).send();
  });

  app.post('/rooms/:id/admins/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { id, userId } = parse(RoomUserParams, request.params);
    const { chat } = await assertCanGrantAdmin(db, authOf(request).user, id, userId);
    await setRole(db, chat.id, userId, 'admin');
    await announce(chat.id, userId, 'role_changed');
    return reply.code(204).send();
  });

  app.delete('/rooms/:id/admins/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { id, userId } = parse(RoomUserParams, request.params);
    const { chat } = await assertCanRevokeAdmin(db, authOf(request).user, id, userId);
    await setRole(db, chat.id, userId, 'member');
    await announce(chat.id, userId, 'role_changed');
    return reply.code(204).send();
  });

  app.get(
    '/rooms/:id/invites',
    { preHandler: requireAuth },
    async (request): Promise<RoomInvitesResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const { chat } = await assertCanManageRoom(db, authOf(request).user, id, 'admin');
      return { invites: await listRoomInvites(db, chat.id) };
    },
  );

  app.delete('/rooms/:id/invites/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { id, userId } = parse(RoomUserParams, request.params);
    const { chat } = await assertCanManageRoom(db, authOf(request).user, id, 'admin');
    if (!(await deleteInvite(db, chat.id, userId))) {
      throw new HttpError(404, 'invitation_not_found', 'No such invitation');
    }
    await announce(chat.id, userId, 'invite_revoked');
    return reply.code(204).send();
  });

  // ---- bans (R7) ----

  /** Remove = ban. Once the membership row is gone, fan-out, reads and posts all stop at once. */
  app.post('/rooms/:id/bans/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { id, userId } = parse(RoomUserParams, request.params);
    const { user } = authOf(request);
    const { chat } = await assertCanBanFromRoom(db, user, id, userId);
    await banMember(db, chat.id, userId, user.id);
    // The banned user's tabs get it via `userId`, so their client drops the room.
    await announce(chat.id, userId, 'banned');
    return reply.code(204).send();
  });

  app.get(
    '/rooms/:id/bans',
    { preHandler: requireAuth },
    async (request): Promise<RoomBansResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const { chat } = await assertCanManageRoom(db, authOf(request).user, id, 'admin');
      return { bans: await listBans(db, chat.id) };
    },
  );

  app.delete('/rooms/:id/bans/:userId', { preHandler: requireAuth }, async (request, reply) => {
    const { id, userId } = parse(RoomUserParams, request.params);
    const { chat } = await assertCanManageRoom(db, authOf(request).user, id, 'admin');
    if (!(await unban(db, chat.id, userId))) {
      throw new HttpError(404, 'ban_not_found', 'That user is not banned');
    }
    await announce(chat.id, userId, 'unbanned');
    return reply.code(204).send();
  });
}
