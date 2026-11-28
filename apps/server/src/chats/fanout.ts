import type { ServerEvent } from '@chat/shared';
import type { ChatRow } from '../db/schema.js';
import type { ConnectionRegistry } from '../realtime/registry.js';
import { GLOBAL_CHAT_ID } from './global.js';

/**
 * Pushes an event to every connected user who can read the chat. Call only
 * after the DB write has committed (DESIGN.md §6). Offline users get nothing
 * here; they read the history on their next load (R11).
 */
export function publishToChat(
  registry: ConnectionRegistry,
  chat: ChatRow,
  event: ServerEvent,
): void {
  if (chat.id === GLOBAL_CHAT_ID) {
    registry.broadcast(event);
    return;
  }
  // Step 6: loop over chat members and registry.sendToUser(memberId, event).
}
