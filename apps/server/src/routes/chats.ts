import {
  ChatIdParams,
  FILE_MAX_BYTES,
  FileIdParams,
  FileMessageFields,
  FileQuery,
  EditMessageRequest,
  HistoryQuery,
  MarkReadRequest,
  MessageIdParams,
  formatBytes,
  SendMessageRequest,
  type ChatListResponse,
  type ChatMembersResponse,
  type HistoryResponse,
  type MarkReadResponse,
  type SendMessageResponse,
} from '@chat/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import {
  assertCanDeleteMessage,
  assertCanEditMessage,
  assertCanPostInChat,
  assertCanReadChat,
} from '../chats/access.js';
import { publishToChat } from '../chats/fanout.js';
import {
  contentDisposition,
  discardStaged,
  openStored,
  stageUpload,
  type StagedFile,
} from '../chats/files.js';
import {
  assertReplyTarget,
  createMessage,
  deleteMessage,
  editMessage,
  listHistory,
} from '../chats/messages.js';
import { listMembers, listMyChats, markRead } from '../chats/rooms.js';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { attachments } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import { originAllowed } from '../http/origin.js';
import type { PresenceTracker } from '../realtime/presence.js';
import type { ConnectionRegistry } from '../realtime/registry.js';

export function chatRoutes(
  app: FastifyInstance,
  db: Db,
  registry: ConnectionRegistry,
  presence: PresenceTracker,
  config: Config,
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

  /**
   * Send a message. JSON `{ body }` for text; multipart/form-data with one
   * `file` and an optional `comment` for a file (DESIGN.md §9). Permission is
   * checked before a single byte of the file is read.
   */
  app.post('/chats/:id/messages', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(ChatIdParams, request.params);
    const { user } = authOf(request);
    const author = { id: user.id, username: user.username };

    let message;
    if (request.isMultipart()) {
      // A cross-site <form> can send multipart without a preflight.
      if (!originAllowed(request, config.WS_ALLOWED_ORIGINS)) {
        throw new HttpError(403, 'forbidden_origin', 'Origin not allowed');
      }
      const { chat } = await assertCanPostInChat(db, user, id);
      const { staged, fields } = await readFileMessage(request, config.FILES_DIR, chat.id);
      try {
        await assertReplyTarget(db, chat.id, fields.replyToId);
      } catch (err) {
        await discardStaged(staged);
        throw err;
      }
      message = await createMessage(db, {
        chatId: chat.id,
        author,
        body: '',
        replyToId: fields.replyToId,
        file: { staged, comment: fields.comment },
      });
    } else {
      const body = parse(SendMessageRequest, request.body);
      const { chat } = await assertCanPostInChat(db, user, id);
      await assertReplyTarget(db, chat.id, body.replyToId);
      message = await createMessage(db, {
        chatId: chat.id,
        author,
        body: body.body,
        replyToId: body.replyToId,
      });
    }
    // The insert has committed; now fan out (DESIGN.md §6).
    await publishToChat(db, registry, id, { type: 'message.new', message });

    const res: SendMessageResponse = { message };
    return reply.code(201).send(res);
  });

  /** Edit: author only; a file message's text is its comment (§7). */
  app.patch(
    '/messages/:id',
    { preHandler: requireAuth },
    async (request): Promise<SendMessageResponse> => {
      const { id } = parse(MessageIdParams, request.params);
      const { body } = parse(EditMessageRequest, request.body);
      const { row, chat } = await assertCanEditMessage(db, authOf(request).user, id);
      const message = await editMessage(db, row, body);
      await publishToChat(db, registry, chat.id, { type: 'message.edited', message });
      return { message };
    },
  );

  /** Delete: the author, or a room admin/owner (never in DMs). Files go too. */
  app.delete('/messages/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(MessageIdParams, request.params);
    const { row, chat } = await assertCanDeleteMessage(db, authOf(request).user, id);
    await deleteMessage(db, row, config.FILES_DIR);
    await publishToChat(db, registry, chat.id, {
      type: 'message.deleted',
      chatId: chat.id,
      messageId: row.id,
    });
    return reply.code(204).send();
  });

  /**
   * Download an attachment. Checks *current* membership of its chat (R8):
   * leaving or being banned means 404, though the file stays on disk.
   * `?inline=1` shows images in the page; everything else is a download.
   */
  app.get('/files/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = parse(FileIdParams, request.params);
    const { inline } = parse(FileQuery, request.query);
    const notFound = () => new HttpError(404, 'file_not_found', 'File not found');

    const [row] = await db.select().from(attachments).where(eq(attachments.id, id));
    if (!row) throw notFound();
    try {
      await assertCanReadChat(db, authOf(request).user, row.chatId);
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 404) throw notFound();
      throw err;
    }
    const stored = await openStored(config.FILES_DIR, row.storagePath);
    if (!stored) {
      request.log.warn({ attachmentId: row.id }, 'attachment missing on disk');
      throw notFound();
    }

    const asImage = row.isImage && inline !== undefined;
    return (
      reply
        .header('content-type', asImage ? row.mime : 'application/octet-stream')
        .header('content-length', stored.size)
        .header(
          'content-disposition',
          contentDisposition(asImage ? 'inline' : 'attachment', row.originalName),
        )
        .header('x-content-type-options', 'nosniff')
        // Even if something renders it, it can't run scripts or load anything.
        .header('content-security-policy', "default-src 'none'; img-src 'self'; sandbox")
        // Revalidate every time: access can be lost (R8), so no reuse from cache.
        .header('cache-control', 'private, no-cache')
        .send(stored.stream)
    );
  });

  /** Reads the multipart body: exactly one `file`, plus text fields. */
  async function readFileMessage(request: FastifyRequest, filesDir: string, chatId: string) {
    let staged: StagedFile | undefined;
    const raw: Record<string, string> = {};
    try {
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || staged) {
            part.file.resume();
            throw new HttpError(400, 'one_file_only', 'Send exactly one file, in the "file" field');
          }
          staged = await stageUpload(filesDir, chatId, part);
        } else if (typeof part.value === 'string') {
          raw[part.fieldname] = part.value;
        }
      }
      if (!staged) throw new HttpError(400, 'file_required', 'No file in the upload');
      return { staged, fields: parse(FileMessageFields, raw) };
    } catch (err) {
      if (staged) await discardStaged(staged);
      throw toUploadError(err);
    }
  }
}

/** The multipart plugin's own limit errors, in our error shape. */
function toUploadError(err: unknown): unknown {
  const code = (err as { code?: string }).code;
  if (code === 'FST_REQ_FILE_TOO_LARGE') {
    return new HttpError(
      413,
      'file_too_large',
      `Files can be at most ${formatBytes(FILE_MAX_BYTES)}`,
    );
  }
  if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT' || code === 'FST_FIELDS_LIMIT') {
    return new HttpError(400, 'one_file_only', 'Send exactly one file, in the "file" field');
  }
  return err;
}
