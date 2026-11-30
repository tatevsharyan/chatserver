import type { ChatSummary } from '@chat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { ManageRoom } from './ManageRoom';

/** Invite (private rooms), Manage (owner/admins) and Leave (everyone but the owner, R6). */
export function RoomActions({ chat, myUserId }: { chat: ChatSummary; myUserId: string }) {
  const qc = useQueryClient();
  const [managing, setManaging] = useState(false);
  const [username, setUsername] = useState('');
  const invite = useMutation({
    mutationFn: () => api.invite(chat.id, username.trim()),
    onSuccess: () => setUsername(''),
  });
  const leave = useMutation({
    mutationFn: () => api.leave(chat.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (username.trim()) invite.mutate();
  };

  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
      {chat.visibility === 'private' && (
        <form onSubmit={submit} style={{ display: 'inline-flex', gap: 4 }}>
          <input
            placeholder="invite username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            style={{ width: 120 }}
          />
          <button type="submit" disabled={invite.isPending}>
            Invite
          </button>
        </form>
      )}
      {invite.isSuccess && <span style={{ color: 'green' }}>invited</span>}
      {invite.error && <span style={{ color: 'crimson' }}>{invite.error.message}</span>}
      {chat.role !== 'member' && <button onClick={() => setManaging(true)}>Manage</button>}
      {managing && (
        <ManageRoom chat={chat} myUserId={myUserId} onClose={() => setManaging(false)} />
      )}
      {chat.role !== 'owner' && (
        <button
          onClick={() => {
            if (confirm(`Leave #${chat.name}?`)) leave.mutate();
          }}
          disabled={leave.isPending}
        >
          Leave
        </button>
      )}
      {leave.error && <span style={{ color: 'crimson' }}>{leave.error.message}</span>}
    </span>
  );
}
