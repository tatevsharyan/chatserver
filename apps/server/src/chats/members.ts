import type { ChatMember } from '@chat/shared';
import { asc, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { users, type ChatRow } from '../db/schema.js';
import type { PresenceTracker } from '../realtime/presence.js';
import { GLOBAL_CHAT_ID } from './global.js';

/**
 * Members of a chat the caller may read, each with live presence.
 * Step 4/5: the global chat has every user as a member. Step 6 reads
 * chat_members instead.
 */
export async function listMembers(
  db: Db,
  chat: ChatRow,
  presence: PresenceTracker,
): Promise<ChatMember[]> {
  if (chat.id !== GLOBAL_CHAT_ID) return [];
  const rows = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .orderBy(asc(sql`lower(${users.username})`));
  return rows.map((user) => ({ user, status: presence.statusOf(user.id) }));
}
