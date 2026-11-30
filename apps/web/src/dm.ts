import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

/**
 * Opens the DM with a user: creates it if needed (server checks R4), waits
 * until it is in the chat list, then hands its id to `onOpen`.
 */
export function useOpenDm(onOpen: (chatId: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.openDm,
    onSuccess: async (chat) => {
      await qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['friends'] });
      onOpen(chat.id);
    },
  });
}
