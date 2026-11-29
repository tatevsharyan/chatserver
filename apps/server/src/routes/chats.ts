import {
  ChatIdParams,
  HistoryQuery,
  SendMessageRequest,
  type ChatListResponse,
  type ChatMembersResponse,
  type HistoryResponse,
  type SendMessageResponse,
} from '@chat/shared';
import type { FastifyInstance } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import { assertCanPostInChat, assertCanReadChat, listReadableChats } from '../chats/access.js';
import { publishToChat } from '../chats/fanout.js';
import { listMembers } from '../chats/members.js';
import { createMessage, listHistory, toChatSummary } from '../chats/messages.js';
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
    const chats = await listReadableChats(db, authOf(request).user);
    return { chats: chats.map(toChatSummary) };
  });

  app.get(
    '/chats/:id/members',
    { preHandler: requireAuth },
    async (request): Promise<ChatMembersResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const chat = await assertCanReadChat(db, authOf(request).user, id);
      return { members: await listMembers(db, chat, presence) };
    },
  );

  app.get(
    '/chats/:id/messages',
    { preHandler: requireAuth },
    async (request): Promise<HistoryResponse> => {
      const { id } = parse(ChatIdParams, request.params);
      const query = parse(HistoryQuery, request.query);
      const chat = await assertCanReadChat(db, authOf(request).user, id);
      return listHistory(db, chat.id, query);
    },
  );

  app.post('/chats/:id/messages', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const body = parse(SendMessageRequest, request.body);
    const { user } = authOf(request);
    const chat = await assertCanPostInChat(db, user, id);

    const message = await createMessage(db, {
      chatId: chat.id,
      author: { id: user.id, username: user.username },
      body: body.body,
    });
    // The insert has committed; now fan out (DESIGN.md §6).
    publishToChat(registry, chat, { type: 'message.new', message });

    const res: SendMessageResponse = { message };
    return reply.code(201).send(res);
  });
}
