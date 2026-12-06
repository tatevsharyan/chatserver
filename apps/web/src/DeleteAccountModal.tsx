import type { ChatSummary, PublicUser } from '@chat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { Modal } from './Modal';
import { expectSignOut, forgetAccount } from './session';

/**
 * R10: deleting the account deletes the rooms you own (with their messages
 * and files) and keeps your messages elsewhere as "deleted user" (Q5). The
 * current password confirms it.
 */
export function DeleteAccountModal({
  user,
  chats,
  onClose,
}: {
  user: PublicUser;
  chats: ChatSummary[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const owned = chats.filter((c) => c.kind === 'room' && c.role === 'owner');
  const remove = useMutation({
    meta: { inlineError: true },
    mutationFn: () => {
      expectSignOut();
      return api.deleteAccount(password);
    },
    // Every session is gone; nothing of this account stays in memory.
    onSuccess: () => forgetAccount(qc),
    onError: () => expectSignOut(false),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    remove.mutate();
  };

  return (
    <Modal title="Delete account" onClose={onClose}>
      <form className="modal-body form" onSubmit={submit}>
        <p style={{ margin: 0 }}>
          This permanently deletes <strong>{user.username}</strong> and signs you out everywhere.
        </p>
        {owned.length > 0 ? (
          <div>
            These rooms you own will be deleted for everyone, with all their messages and files:
            <ul style={{ margin: '4px 0 0' }}>
              {owned.map((c) => (
                <li key={c.id}>
                  {c.visibility === 'private' ? '🔒' : '#'}
                  {c.name}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            You don’t own any rooms.
          </p>
        )}
        <p className="muted" style={{ margin: 0 }}>
          Your messages in other rooms and in DMs stay, shown as “deleted user”. Your username and
          email become free for new accounts.
        </p>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
            autoFocus
          />
        </label>
        {remove.error && <p className="error">{remove.error.message}</p>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" className="danger-button" disabled={!password || remove.isPending}>
            Delete my account
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
