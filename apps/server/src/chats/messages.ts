import type { Attachment, Message } from '@chat/shared';
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { attachments, messages, users, type MessageRow } from '../db/schema.js';
import { commitStaged, discardStaged, toAttachment, type StagedFile } from './files.js';

type Author = { id: string; username: string } | null;

export function toMessage(row: MessageRow, author: Author, files: Attachment[] = []): Message {
  return {
    id: row.id,
    chatId: row.chatId,
    author,
    body: row.body,
    attachments: files,
    replyToId: row.replyToId,
    editedAt: row.editedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Keyset page, newest first: ids below `before` (or the newest when omitted). */
export async function listHistory(
  db: Db,
  chatId: string,
  { before, limit }: { before?: number; limit: number },
): Promise<{ messages: Message[]; hasMore: boolean }> {
  const rows = await db
    .select({ message: messages, authorId: users.id, authorName: users.username })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(
      before
        ? and(eq(messages.chatId, chatId), lt(messages.id, before))
        : eq(messages.chatId, chatId),
    )
    .orderBy(desc(messages.id))
    // One extra row tells us whether an older page exists.
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const files = await attachmentsOf(
    db,
    page.map((r) => r.message.id),
  );
  return {
    messages: page.map((r) =>
      toMessage(
        r.message,
        r.authorId && r.authorName ? { id: r.authorId, username: r.authorName } : null,
        files.get(r.message.id),
      ),
    ),
    hasMore,
  };
}

/** Attachments of a page of messages, in one query. */
async function attachmentsOf(db: Db, messageIds: number[]): Promise<Map<number, Attachment[]>> {
  const byMessage = new Map<number, Attachment[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await db
    .select()
    .from(attachments)
    .where(inArray(attachments.messageId, messageIds))
    .orderBy(asc(attachments.createdAt));
  for (const row of rows) {
    const list = byMessage.get(row.messageId) ?? [];
    list.push(toAttachment(row));
    byMessage.set(row.messageId, list);
  }
  return byMessage;
}

/**
 * Saves a message, with an optional staged file, in one transaction. The file
 * is moved into place as the last step inside it: if anything fails, the
 * message, the row and the file are all gone (no orphans either way).
 */
export async function createMessage(
  db: Db,
  input: {
    chatId: string;
    author: { id: string; username: string };
    body: string;
    file?: { staged: StagedFile; comment: string | null };
  },
): Promise<Message> {
  const { file } = input;
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(messages)
        .values({ chatId: input.chatId, authorId: input.author.id, body: input.body })
        .returning();
      const files: Attachment[] = [];
      if (file) {
        const [att] = await tx
          .insert(attachments)
          .values({
            id: file.staged.id,
            messageId: row!.id,
            chatId: input.chatId,
            uploaderId: input.author.id,
            originalName: file.staged.originalName,
            mime: file.staged.mime,
            sizeBytes: file.staged.sizeBytes,
            isImage: file.staged.isImage,
            comment: file.comment,
            storagePath: file.staged.storagePath,
          })
          .returning();
        files.push(toAttachment(att!));
        await commitStaged(file.staged);
      }
      return toMessage(row!, input.author, files);
    });
  } catch (err) {
    if (file) await discardStaged(file.staged);
    throw err;
  }
}
