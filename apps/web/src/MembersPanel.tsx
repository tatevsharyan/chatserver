import type { PresenceStatus } from '@chat/shared';
import { useQuery } from '@tanstack/react-query';
import type { CSSProperties } from 'react';
import { api } from './api';
import { membersKey, sortMembers } from './presence';

export const PRESENCE_COLORS: Record<PresenceStatus, string> = {
  online: '#2a9d48',
  afk: '#e0a100',
  offline: '#aaa',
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
    <aside style={styles.panel}>
      <h2 style={styles.title}>Members</h2>
      {members.isPending && <p style={styles.muted}>Loading…</p>}
      {members.isError && <p style={styles.error}>Could not load members.</p>}
      <ul style={styles.list}>
        {sortMembers(members.data ?? []).map(({ user, role, status }) => (
          <li key={user.id} style={styles.item} title={LABELS[status]}>
            <span style={{ ...styles.dot, background: PRESENCE_COLORS[status] }} aria-hidden />
            <span style={status === 'offline' ? styles.muted : undefined}>
              {user.username}
              {user.id === myUserId && ' (you)'}
            </span>
            {status === 'afk' && <span style={styles.muted}> AFK</span>}
            {role !== 'member' && <span style={styles.badge}>{role}</span>}
          </li>
        ))}
      </ul>
    </aside>
  );
}

const styles = {
  panel: {
    width: 200,
    height: '70vh',
    overflowY: 'auto',
    border: '1px solid #ccc',
    borderRadius: 6,
    padding: '8px 12px',
    boxSizing: 'border-box',
  },
  title: { fontSize: 14, margin: '0 0 8px' },
  list: { listStyle: 'none', margin: 0, padding: 0 },
  item: { display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0' },
  badge: {
    marginLeft: 'auto',
    fontSize: 11,
    padding: '0 5px',
    borderRadius: 8,
    background: '#eef',
    color: '#447',
  },
  dot: { width: 9, height: 9, borderRadius: '50%', flex: 'none' },
  muted: { color: '#777', fontSize: 13 },
  error: { color: 'crimson', fontSize: 13 },
} satisfies Record<string, CSSProperties>;
