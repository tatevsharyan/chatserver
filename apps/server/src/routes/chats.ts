import {
  ChatIdParams,
  HistoryQuery,
  MarkReadRequest,
  SendMessageRequest,
  type ChatListResponse,
  type ChatMembersResponse,
  type HistoryResponse,
  type MarkReadResponse,
  type SendMessageResponse,
} from '@chat/shared';
import type { FastifyInstance } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import { assertCanPostInChat, assertCanReadChat } from '../chats/access.js';
import { publishToChat } from '../chats/fanout.js';
import { createMessage, listHistory } from '../chats/messages.js';
import { listMembers, listMyChats, markRead } from '../chats/rooms.js';
import type { Db } from '../db/client.js';
import { parse } from '../http/errors.js';
import type { PresenceTracker } from '../realtime/presence.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

export function chatRoutes(
  app: FastifyInstance,
  db: Db,
  registry: ConnectionRegistry,
  presence: PresenceTracker,
): void {
  app.get('/chats', { preHandler: requireAuth }, async (request): Promise<ChatListResponse> => {
    return { chats: await listMyChats(db, authOf(request).user.id) };
  });

  app.get(
    '/chats/:id/members',
    { preHandler: requireAuth },
    async (request): Promise<ChatMembersResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const { chat } = await assertCanReadChat(db, authOf(request).user, id);
      return { members: await listMembers(db, chat.id, presence) };
    },
  );

  app.get(
    '/chats/:id/messages',
    { preHandler: requireAuth },
    async (request): Promise<HistoryResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const query = parse(HistoryQuery, request.query);
      const { chat } = await assertCanReadChat(db, authOf(request).user, id);
      return listHistory(db, chat.id, query);
    },
  );

  /** Marks the chat read up to a message (default: newest). Clears the badge in every tab. */
  app.post(
    '/chats/:id/read',
    { preHandler: requireAuth },
    async (request): Promise<MarkReadResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const { messageId } = parse(MarkReadRequest, request.body ?? {});
      const { user } = authOf(request);
      // Reading is enough: a frozen DM (R5) can still be marked read.
      const { chat } = await assertCanReadChat(db, user, id);
      const lastReadMessageId = await markRead(db, chat.id, user.id, messageId);
      registry.sendToUser(user.id, { type: 'chat.read', chatId: chat.id, lastReadMessageId });
      return { lastReadMessageId };
    },
  );

  app.post('/chats/:id/messages', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const body = parse(SendMessageRequest, request.body);
    const { user } = authOf(request);
    const { chat } = await assertCanPostInChat(db, user, id);

    const message = await createMessage(db, {
      chatId: chat.id,
      author: { id: user.id, username: user.username },
      body: body.body,
    });
    // The insert has committed; now fan out (DESIGN.md §6).
    await publishToChat(db, registry, chat.id, { type: 'message.new', message });

    const res: SendMessageResponse = { message };
    return reply.code(201).send(res);
  });
}
