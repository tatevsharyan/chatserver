import type { ChatSummary } from '@chat/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { addMessage, removeMessage, replaceMessage } from './messages';
import { bumpUnread, isReading } from './unread';
import { applyPresence, trackActivity } from './presence';
import { expectSignOut, sessionLost } from './session';
import { toast } from './toast';
import { RealtimeClient, type RealtimeStatus } from './ws';

/** Keeps one WebSocket open while signed in and applies its events to the cache. */
export function useRealtime(myUserId: string): RealtimeStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  useEffect(() => {
    expectSignOut(false); // a new signed-in session
    let wasOpen = false;
    const client = new RealtimeClient({
      onStatus: (s) => {
        setStatus(s);
        if (s !== 'open') return;
        // Presence is only pushed on change, so take a fresh snapshot on every open.
        void qc.invalidateQueries({ queryKey: ['members'] });
        void qc.invalidateQueries({ queryKey: ['friends'] });
        // Reconnected: events may have been missed while offline, so reload.
        if (wasOpen) {
          for (const key of ['messages', 'chats', 'invites', 'catalog']) {
            void qc.invalidateQueries({ queryKey: [key] });
          }
        }
        wasOpen = true;
      },
      onEvent: (event) => {
        if (event.type === 'message.new') {
          addMessage(qc, event.message);
          const { chatId, author } = event.message;
          // Reading it now: ChatView marks it read. Otherwise it's unread.
          if (author?.id !== myUserId && !isReading(chatId)) bumpUnread(qc, chatId);
        } else if (event.type === 'message.edited') {
          replaceMessage(qc, event.message);
        } else if (event.type === 'message.deleted') {
          removeMessage(qc, event.chatId, event.messageId);
          // An unread message may be gone: take the server's count.
          void qc.invalidateQueries({ queryKey: ['chats'] });
        } else if (event.type === 'chat.read') {
          // Read in this or another tab: take the server's count.
          void qc.invalidateQueries({ queryKey: ['chats'] });
        } else if (event.type === 'presence') applyPresence(qc, event.userId, event.status);
        else if (event.type === 'friend.request' || event.type === 'friend.update') {
          // Contacts changed; a DM may have become writable or read-only (R4/R5).
          void qc.invalidateQueries({ queryKey: ['friends'] });
          void qc.invalidateQueries({ queryKey: ['chats'] });
        } else if (event.type === 'membership') {
          if (event.change === 'banned' && event.userId === myUserId) {
            // Removed from a room: say so, and drop what we cached of it.
            const name = qc
              .getQueryData<ChatSummary[]>(['chats'])
              ?.find((c) => c.id === event.chatId)?.name;
            toast.info(`You were removed from #${name ?? 'a room'}.`);
            qc.removeQueries({ queryKey: ['messages', event.chatId] });
            qc.removeQueries({ queryKey: ['members', event.chatId] });
          }
          if (event.change === 'room_deleted') {
            const name = qc
              .getQueryData<ChatSummary[]>(['chats'])
              ?.find((c) => c.id === event.chatId)?.name;
            // The owner who deleted it already knows.
            if (event.userId !== myUserId)
              toast.info(`#${name ?? 'a room'} was deleted by its owner.`);
            qc.removeQueries({ queryKey: ['messages', event.chatId] });
            qc.removeQueries({ queryKey: ['members', event.chatId] });
          }
          // Membership, roles, settings or invitations changed: refresh the lists.
          void qc.invalidateQueries({ queryKey: ['chats'] });
          void qc.invalidateQueries({ queryKey: ['roomInvites', event.chatId] });
          void qc.invalidateQueries({ queryKey: ['roomBans', event.chatId] });
          void qc.invalidateQueries({ queryKey: ['members', event.chatId] });
          // History may have moved on while I was out of the room.
          void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          void qc.invalidateQueries({ queryKey: ['catalog'] });
          void qc.invalidateQueries({ queryKey: ['invites'] });
        }
      },
      // Signed out from another place: back to sign-in, saying why.
      onSessionEnded: (reason) => sessionLost(qc, reason),
    });
    client.start();
    const stopTracking = trackActivity(() => client.send({ type: 'activity' }));
    return () => {
      stopTracking();
      client.stop();
    };
  }, [qc, myUserId]);
  return status;
}
