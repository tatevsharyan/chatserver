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
    <>
      {chat.visibility === 'private' && (
        <form onSubmit={submit}>
          <input
            placeholder="invite username"
            aria-label="Username to invite"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <button type="submit" disabled={invite.isPending}>
            Invite
          </button>
        </form>
      )}
      {invite.isSuccess && <span className="muted">invited ✓</span>}
      {invite.error && <span className="error">{invite.error.message}</span>}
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
      {leave.error && <span className="error">{leave.error.message}</span>}
    </>
  );
}
