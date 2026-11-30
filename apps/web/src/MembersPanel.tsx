import type { PresenceStatus } from '@chat/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { membersKey, sortMembers } from './presence';

export const PRESENCE_COLORS: Record<PresenceStatus, string> = {
  online: 'var(--ok)',
  afk: '#e0a100',
  offline: '#9aa1ab',
};
const LABELS: Record<PresenceStatus, string> = { online: 'online', afk: 'AFK', offline: 'offline' };

export function MembersPanel({ chatId, myUserId }: { chatId: string; myUserId: string }) {
  const members = useQuery({
    queryKey: membersKey(chatId),
    queryFn: () => api.members(chatId),
    // `presence` events keep it fresh; reloaded on (re)connect (see App).
    staleTime: Infinity,
  });

  return (
    <aside className="members">
      <h2>Members{members.data ? ` · ${members.data.length}` : ''}</h2>
      {members.isPending && <p className="muted">Loading…</p>}
      {members.isError && <p className="error">Could not load members.</p>}
      <ul className="plain-list">
        {sortMembers(members.data ?? []).map(({ user, role, status }) => (
          <li key={user.id} className="member" title={LABELS[status]}>
            <span className="dot" style={{ background: PRESENCE_COLORS[status] }} aria-hidden />
            <span className={status === 'offline' ? 'muted' : undefined}>
              {user.username}
              {user.id === myUserId && ' (you)'}
            </span>
            {status === 'afk' && <span className="muted">AFK</span>}
            {role !== 'member' && <span className="badge">{role}</span>}
          </li>
        ))}
      </ul>
    </aside>
  );
}
