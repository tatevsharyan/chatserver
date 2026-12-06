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

/** Replaces a message after an edit (POST response of PATCH, or message.edited). */
export function replaceMessage(qc: QueryClient, message: Message): void {
  qc.setQueryData<MessagesData>(
    messagesKey(message.chatId),
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((p) => ({
          ...p,
          messages: p.messages.map((m) => (m.id === message.id ? message : m)),
        })),
      },
  );
}

/** Drops a deleted message; replies to it now show "message deleted" (§7). */
export function removeMessage(qc: QueryClient, chatId: string, messageId: number): void {
  qc.setQueryData<MessagesData>(
    messagesKey(chatId),
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((p) => ({
          ...p,
          messages: p.messages
            .filter((m) => m.id !== messageId)
            .map((m) =>
              m.replyTo?.id === messageId
                ? { ...m, replyTo: { id: messageId, author: null, preview: '', deleted: true } }
                : m,
            ),
        })),
      },
  );
}
