import type { SessionInfo } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { LoadError } from './LoadError';
import { expectSignOut } from './session';
import { describeBrowser } from './userAgent';

/**
 * Signed-in browsers (DESIGN.md §5): revoke one, or every one but this.
 * Revoking this browser is the same as signing out.
 */
export function SessionsPage({ onSignedOut }: { onSignedOut: () => void }) {
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sessions'] });

  const revoke = useMutation({
    mutationFn: (s: SessionInfo) => {
      if (s.current) expectSignOut();
      return api.revokeSession(s.id);
    },
    onSuccess: (_, s) => (s.current ? onSignedOut() : refresh()),
    onError: () => expectSignOut(false),
  });
  const revokeOthers = useMutation({
    mutationFn: api.revokeOtherSessions,
    onSuccess: refresh,
  });

  const list = sessions.data ?? [];
  const others = list.filter((s) => !s.current).length;
  const onRevoke = (s: SessionInfo) => {
    if (s.current && !confirm('This is the browser you are using. Sign out here?')) return;
    revoke.mutate(s);
  };

  return (
    <div className="page">
      <h1 style={{ fontSize: 20, margin: '0 0 4px' }}>Sessions</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Browsers signed in to your account. Revoking one signs it out and closes its tabs.
      </p>
      {sessions.isPending && <p className="muted">Loading…</p>}
      {sessions.isError && !sessions.data && (
        <LoadError what="your sessions" onRetry={() => void sessions.refetch()} />
      )}
      {list.length > 0 && (
        <table className="sessions">
          <thead>
            <tr>
              <th>Browser</th>
              <th>IP address</th>
              <th>Signed in</th>
              <th>Last active</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id} className={s.current ? 'current' : undefined}>
                <td title={s.userAgent ?? undefined}>
                  {describeBrowser(s.userAgent)}
                  {s.current && <span className="badge-current">this browser</span>}
                </td>
                <td>{s.ip ?? '—'}</td>
                <td>{formatTime(s.createdAt)}</td>
                <td>{s.current ? 'now' : formatTime(s.lastSeenAt)}</td>
                <td>
                  <button
                    className={s.current ? undefined : 'link danger'}
                    onClick={() => onRevoke(s)}
                    disabled={revoke.isPending}
                  >
                    {s.current ? 'Sign out' : 'Revoke'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {sessions.data && others === 0 && <p className="muted">Only this browser is signed in.</p>}
      <div style={{ marginTop: 16 }}>
        <button
          onClick={() => revokeOthers.mutate()}
          disabled={others === 0 || revokeOthers.isPending}
        >
          Sign out all other sessions
        </button>
        {revokeOthers.data !== undefined && (
          <span className="muted">
            {' '}
            Signed out {revokeOthers.data} other session{revokeOthers.data === 1 ? '' : 's'}.
          </span>
        )}
      </div>
    </div>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
