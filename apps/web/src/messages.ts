import type { HistoryResponse, Message } from '@chat/shared';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';

export const messagesKey = (chatId: string) => ['messages', chatId] as const;

/** Pages are newest-first; pageParam is the `before` id (undefined = newest page). */
export type MessagesData = InfiniteData<HistoryResponse, number | undefined>;

/**
 * Adds a message (from the POST response or a message.new event) to the
 * loaded history. The same message usually arrives both ways, so drop
 * duplicates by id.
 */
export function addMessage(qc: QueryClient, message: Message): void {
  qc.setQueryData<MessagesData>(messagesKey(message.chatId), (data) => {
    if (!data || data.pages.length === 0) return data; // not loaded yet; the fetch will include it
    if (data.pages.some((p) => p.messages.some((m) => m.id === message.id))) return data;
    const [newest, ...older] = data.pages;
    const messages = [message, ...newest!.messages].sort((a, b) => b.id - a.id);
    return { ...data, pages: [{ ...newest!, messages }, ...older] };
  });
}

/** Oldest-first list for rendering. */
export function flatten(data: { pages: HistoryResponse[] } | undefined): Message[] {
  if (!data) return [];
  return data.pages.flatMap((p) => p.messages).reverse();
}
