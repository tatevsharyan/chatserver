import { PASSWORD_MIN } from '@chat/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { PasswordFields } from './ChangePasswordModal';

/**
 * Opened from the e-mailed link `#/reset/<token>`. Setting the password signs
 * out every session, so afterwards the user signs in again.
 */
export function ResetPasswordPage({ token, onDone }: { token: string; onDone: () => void }) {
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const reset = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.resetPassword(token, next),
    onSuccess: onDone,
  });
  const mismatch = confirm.length > 0 && next !== confirm;
  const tooShort = next.length > 0 && next.length < PASSWORD_MIN;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!mismatch && !tooShort) reset.mutate();
  };

  return (
    <form className="auth form" onSubmit={submit}>
      <h1 style={{ marginTop: 0 }}>Chat</h1>
      <h2 style={{ fontSize: 16 }}>Choose a new password</h2>
      <PasswordFields
        next={next}
        confirm={confirm}
        onNext={setNext}
        onConfirm={setConfirm}
        tooShort={tooShort}
        mismatch={mismatch}
      />
      <p className="muted" style={{ margin: 0 }}>
        This signs you out on every browser; then sign in with the new password.
      </p>
      {reset.error && <p className="error">{reset.error.message}</p>}
      <div>
        <button
          type="submit"
          className="primary"
          disabled={!next || next !== confirm || tooShort || reset.isPending}
        >
          Set password
        </button>{' '}
        <a href="#/">Back to sign in</a>
      </div>
    </form>
  );
}
