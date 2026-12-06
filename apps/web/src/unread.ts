import { UNREAD_CAP, type ChatSummary } from '@chat/shared';
import type { QueryClient } from '@tanstack/react-query';

/** "99+" at the server's cap. */
export const formatUnread = (n: number) => (n >= UNREAD_CAP ? '99+' : String(n));

/**
 * The chat this tab is showing, and whether the user is at its bottom. Kept
 * outside React: the realtime handler needs it synchronously when a message
 * arrives, to decide between "read it now" and "bump the badge".
 */
let viewing: { chatId: string; atBottom: boolean } | null = null;

export function setViewing(next: typeof viewing): void {
  viewing = next;
}

/** The user can see the newest messages of this chat right now. */
export function isReading(chatId: string): boolean {
  return viewing?.chatId === chatId && viewing.atBottom && document.visibilityState === 'visible';
}

function patchChat(qc: QueryClient, chatId: string, patch: (c: ChatSummary) => ChatSummary) {
  qc.setQueryData<ChatSummary[]>(['chats'], (list) =>
    list?.map((c) => (c.id === chatId ? patch(c) : c)),
  );
}

/** A message from someone else arrived in a chat the user isn't reading. */
export function bumpUnread(qc: QueryClient, chatId: string): void {
  patchChat(qc, chatId, (c) => ({ ...c, unread: Math.min(UNREAD_CAP, c.unread + 1) }));
}

/** Optimistic: the badge goes away as soon as we decide the chat is read. */
export function clearUnread(qc: QueryClient, chatId: string): void {
  patchChat(qc, chatId, (c) => ({ ...c, unread: 0 }));
}
