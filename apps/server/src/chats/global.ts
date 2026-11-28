import type { Db } from '../db/client.js';
import { chats } from '../db/schema.js';

/**
 * Stage 1 prototype (step 4): one public room everyone signed in can read and
 * post to, without membership. Fixed id so it never needs a lookup.
 * Revisit in step 6 when real rooms and membership arrive.
 */
export const GLOBAL_CHAT_ID = '00000000-0000-4000-8000-000000000001';
export const GLOBAL_CHAT_NAME = 'global';

export async function ensureGlobalChat(db: Db): Promise<void> {
  await db
    .insert(chats)
    .values({
      id: GLOBAL_CHAT_ID,
      kind: 'room',
      name: GLOBAL_CHAT_NAME,
      description: 'Everyone who is signed in',
      visibility: 'public',
    })
    .onConflictDoNothing();
}
