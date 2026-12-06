import { rm } from 'node:fs/promises';
import path from 'node:path';
import { REPLY_PREVIEW_MAX, messageBodySchema, type Attachment, type Message } from '@chat/shared';
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { attachments, messages, users, type MessageRow } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import { commitStaged, discardStaged, toAttachment, type StagedFile } from './files.js';

type Author = { id: string; username: string } | null;
type ReplyTo = Message['replyTo'];

export function toMessage(
  row: MessageRow,
  author: Author,
  files: Attachment[] = [],
  replyTo: ReplyTo = null,
): Message {
  return {
    id: row.id,
    chatId: row.chatId,
    author,
    body: row.body,
    attachments: files,
    replyToId: row.replyToId,
    replyTo,
    editedAt: row.editedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const authorOf = (r: { authorId: string | null; authorName: string | null }): Author =>
  r.authorId && r.authorName ? { id: r.authorId, username: r.authorName } : null;

/** Rows joined with their author, the shape every reader below starts from. */
const withAuthor = (db: Db) =>
  db
    .select({ message: messages, authorId: users.id, authorName: users.username })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId));

/** Builds full messages (files + reply quotes) for rows, in two extra queries. */
async function hydrate(
  db: Db,
  rows: { message: MessageRow; authorId: string | null; authorName: string | null }[],
): Promise<Message[]> {
  const files = await attachmentsOf(
    db,
    rows.map((r) => r.message.id),
  );
  const quotes = await replyQuotes(
    db,
    rows.map((r) => r.message.replyToId).filter((id): id is number => id !== null),
  );
  return rows.map((r) =>
    toMessage(
      r.message,
      authorOf(r),
      files.get(r.message.id),
      r.message.replyToId === null ? null : quotes(r.message.replyToId),
    ),
  );
}

/** Keyset page, newest first: ids below `before` (or the newest when omitted). */
export async function listHistory(
  db: Db,
  chatId: string,
  { before, limit }: { before?: number; limit: number },
): Promise<{ messages: Message[]; hasMore: boolean }> {
  const rows = await withAuthor(db)
    .where(
      before
        ? and(eq(messages.chatId, chatId), lt(messages.id, before))
        : eq(messages.chatId, chatId),
    )
    .orderBy(desc(messages.id))
    // One extra row tells us whether an older page exists.
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  return { messages: await hydrate(db, rows.slice(0, limit)), hasMore };
}

/** One full message, or undefined. */
export async function getMessage(db: Db, id: number): Promise<Message | undefined> {
  const rows = await withAuthor(db).where(eq(messages.id, id));
  return (await hydrate(db, rows))[0];
}

/** Attachments of a set of messages, in one query. */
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
 * Quotes for replies: author and a short preview of each original. An id
 * that no longer exists is a deleted message (§7: "message deleted").
 */
async function replyQuotes(db: Db, ids: number[]): Promise<(id: number) => NonNullable<ReplyTo>> {
  const unique = [...new Set(ids)];
  const found = new Map<number, NonNullable<ReplyTo>>();
  if (unique.length) {
    const rows = await withAuthor(db).where(inArray(messages.id, unique));
    const files = await attachmentsOf(
      db,
      rows.map((r) => r.message.id),
    );
    for (const r of rows) {
      const file = files.get(r.message.id)?.[0];
      const text = r.message.body || file?.comment || '';
      const preview = text ? shorten(text) : file ? `📎 ${file.name}` : '';
      found.set(r.message.id, { id: r.message.id, author: authorOf(r), preview, deleted: false });
    }
  }
  return (id) => found.get(id) ?? { id, author: null, preview: '', deleted: true };
}

const shorten = (s: string) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > REPLY_PREVIEW_MAX ? `${flat.slice(0, REPLY_PREVIEW_MAX - 1)}…` : flat;
};

/** A reply must point at an existing message in the same chat. */
export async function assertReplyTarget(
  db: Db,
  chatId: string,
  replyToId: number | undefined,
): Promise<void> {
  if (replyToId === undefined) return;
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, replyToId), eq(messages.chatId, chatId)));
  if (!row)
    throw new HttpError(400, 'invalid_reply', 'The message you reply to is not in this chat');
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
    replyToId?: number;
    file?: { staged: StagedFile; comment: string | null };
  },
): Promise<Message> {
  const { file } = input;
  let id: number;
  try {
    id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(messages)
        .values({
          chatId: input.chatId,
          authorId: input.author.id,
          body: input.body,
          replyToId: input.replyToId ?? null,
        })
        .returning({ id: messages.id });
      if (file) {
        await tx.insert(attachments).values({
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
        });
        await commitStaged(file.staged);
      }
      return row!.id;
    });
  } catch (err) {
    if (file) await discardStaged(file.staged);
    throw err;
  }
  return (await getMessage(db, id))!;
}

/**
 * Edits a message (author only; checked by assertCanEditMessage). A text
 * message keeps the §7 rules (1 byte … 3 KB). A file message's text is its
 * comment, which may become empty.
 */
export async function editMessage(db: Db, row: MessageRow, text: string): Promise<Message> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const files = await tx
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.messageId, row.id));
    if (files.length) {
      await tx
        .update(attachments)
        .set({ comment: text.trim() || null })
        .where(eq(attachments.messageId, row.id));
    } else {
      const body = parse(messageBodySchema, text);
      await tx.update(messages).set({ body }).where(eq(messages.id, row.id));
    }
    await tx.update(messages).set({ editedAt: now }).where(eq(messages.id, row.id));
  });
  return (await getMessage(db, row.id))!;
}

/**
 * Hard-deletes a message (§2.5.5) with its attachment rows, then its files on
 * disk. Unlike losing access (R8), deleting the message deletes the files.
 * Replies keep their reply_to_id and show "message deleted".
 */
export async function deleteMessage(db: Db, row: MessageRow, filesDir: string): Promise<void> {
  const removed = await db.transaction(async (tx) => {
    const files = await tx
      .select({ storagePath: attachments.storagePath })
      .from(attachments)
      .where(eq(attachments.messageId, row.id));
    await tx.delete(messages).where(eq(messages.id, row.id)); // attachments cascade
    return files;
  });
  // After commit: a crash here leaves a stray file, never a row without one.
  for (const f of removed) await rm(path.join(filesDir, f.storagePath), { force: true });
}
