import type { QueryClient } from '@tanstack/react-query';
import { toast } from './toast';

let signingOut = false;

/**
 * Call before signing this browser out on purpose (Sign out, revoking this
 * session, deleting the account): the server closes the socket too, maybe
 * before the request returns, and that must not read as "signed out elsewhere".
 */
export function expectSignOut(expected = true): void {
  signingOut = expected;
}

/** After signing out (or losing the session): nothing of this account stays in memory. */
export function forgetAccount(qc: QueryClient): void {
  qc.clear();
  qc.setQueryData(['me'], null);
  document.title = 'Chat';
  window.history.replaceState(null, '', '#/');
}

const ENDED: Record<string, string> = {
  session_revoked: 'This browser was signed out from another session.',
  password_changed: 'Your password was changed in another session. Please sign in again.',
  password_reset: 'Your password was reset. Please sign in with the new one.',
  account_deleted: 'Your account was deleted.',
};

/**
 * The session ended without this tab asking (revoked elsewhere, expired,
 * password changed): back to sign-in, with a word about why.
 */
export function sessionLost(qc: QueryClient, reason?: string): void {
  if (signingOut) return;
  // Already signed out in this tab: nothing to say twice.
  if (!qc.getQueryData(['me'])) return;
  forgetAccount(qc);
  toast.info(ENDED[reason ?? ''] ?? 'Your session ended. Please sign in again.');
}
