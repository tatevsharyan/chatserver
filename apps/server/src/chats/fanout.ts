import type { ServerEvent } from '@chat/shared';
import type { Db } from '../db/client.js';
import type { ConnectionRegistry } from '../realtime/registry.js';
import { memberIdsOf } from './rooms.js';

/**
 * Pushes an event to every connected member of the chat (all their tabs).
 * Call only after the DB write has committed (DESIGN.md §6). Offline members
 * get nothing here; they read the history on their next load (R11).
 * `alsoTo` reaches users who are no longer members (e.g. the one who left).
 */
export async function publishToChat(
  db: Db,
  registry: ConnectionRegistry,
  chatId: string,
  event: ServerEvent,
  alsoTo: readonly string[] = [],
): Promise<void> {
  const ids = new Set([...(await memberIdsOf(db, chatId)), ...alsoTo]);
  for (const userId of ids) registry.sendToUser(userId, event);
}
