import { PASSWORD_MIN } from '@chat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { Modal } from './Modal';

/** Needs the current password; other sessions are signed out (DESIGN.md §5). */
export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const change = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.changePassword({ currentPassword: current, newPassword: next }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });
  const mismatch = confirm.length > 0 && next !== confirm;
  const tooShort = next.length > 0 && next.length < PASSWORD_MIN;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!mismatch && !tooShort) change.mutate();
  };

  return (
    <Modal title="Change password" onClose={onClose}>
      {change.isSuccess ? (
        <div className="modal-body form">
          <p style={{ margin: 0 }}>Password changed. Your other sessions were signed out.</p>
          <div>
            <button className="primary" onClick={onClose} autoFocus>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form className="modal-body form" onSubmit={submit}>
          <label>
            Current password
            <input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              required
              autoFocus
            />
          </label>
          <PasswordFields
            next={next}
            confirm={confirm}
            onNext={setNext}
            onConfirm={setConfirm}
            tooShort={tooShort}
            mismatch={mismatch}
          />
          <p className="muted" style={{ margin: 0 }}>
            You stay signed in here; every other browser is signed out.
          </p>
          {change.error && <p className="error">{change.error.message}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="submit"
              className="primary"
              disabled={!current || !next || next !== confirm || tooShort || change.isPending}
            >
              Change password
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** New password + confirmation, shared with the reset page. */
export function PasswordFields({
  next,
  confirm,
  onNext,
  onConfirm,
  tooShort,
  mismatch,
}: {
  next: string;
  confirm: string;
  onNext: (v: string) => void;
  onConfirm: (v: string) => void;
  tooShort: boolean;
  mismatch: boolean;
}) {
  return (
    <>
      <label>
        New password
        <input
          type="password"
          value={next}
          onChange={(e) => onNext(e.target.value)}
          autoComplete="new-password"
          required
        />
        {tooShort && <span className="error">At least {PASSWORD_MIN} characters</span>}
      </label>
      <label>
        Repeat new password
        <input
          type="password"
          value={confirm}
          onChange={(e) => onConfirm(e.target.value)}
          autoComplete="new-password"
          required
        />
        {mismatch && <span className="error">Passwords don’t match</span>}
      </label>
    </>
  );
}
