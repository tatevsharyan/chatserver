import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { chats, type ChatRow, type UserRow } from '../db/schema.js';
import { HttpError } from '../http/errors.js';
import { GLOBAL_CHAT_ID } from './global.js';

/*
 * Every chat permission check goes through these helpers (CLAUDE.md, DESIGN.md §8).
 * Step 4: only the global chat exists, and anyone signed in may read and post.
 * Step 6 adds membership and room bans; step 10 adds the DM rules (R4, R5).
 * A chat the user can't access is reported as not found, so ids don't leak.
 */

const notFound = () => new HttpError(404, 'chat_not_found', 'Chat not found');

async function loadChat(db: Db, chatId: string): Promise<ChatRow> {
  const [chat] = await db.select().from(chats).where(eq(chats.id, chatId)).limit(1);
  if (!chat) throw notFound();
  return chat;
}

export async function assertCanReadChat(db: Db, _user: UserRow, chatId: string): Promise<ChatRow> {
  const chat = await loadChat(db, chatId);
  if (chat.id !== GLOBAL_CHAT_ID) throw notFound();
  return chat;
}

export async function assertCanPostInChat(db: Db, user: UserRow, chatId: string): Promise<ChatRow> {
  // Same as read for now; DM freeze (R5) and bans (R7) will differ.
  return assertCanReadChat(db, user, chatId);
}

/** Chats shown in the user's sidebar. */
export async function listReadableChats(db: Db, _user: UserRow): Promise<ChatRow[]> {
  return db.select().from(chats).where(eq(chats.id, GLOBAL_CHAT_ID));
}
