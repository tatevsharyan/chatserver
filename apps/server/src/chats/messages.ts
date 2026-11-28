import type { ChatSummary, Message } from '@chat/shared';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { messages, users, type ChatRow, type MessageRow } from '../db/schema.js';

type Author = { id: string; username: string } | null;

export function toMessage(row: MessageRow, author: Author): Message {
  return {
    id: row.id,
    chatId: row.chatId,
    author,
    body: row.body,
    replyToId: row.replyToId,
    editedAt: row.editedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toChatSummary(chat: ChatRow): ChatSummary {
  return {
    id: chat.id,
    kind: chat.kind,
    name: chat.name,
    description: chat.description,
    visibility: chat.visibility,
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
  return {
    messages: rows
      .slice(0, limit)
      .map((r) =>
        toMessage(
          r.message,
          r.authorId && r.authorName ? { id: r.authorId, username: r.authorName } : null,
        ),
      ),
    hasMore,
  };
}

export async function createMessage(
  db: Db,
  input: { chatId: string; author: { id: string; username: string }; body: string },
): Promise<Message> {
  const [row] = await db
    .insert(messages)
    .values({ chatId: input.chatId, authorId: input.author.id, body: input.body })
    .returning();
  return toMessage(row!, input.author);
}
