import type { ChatMember, PresenceStatus } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type React from 'react';
import { api } from './api';
import { LoadError } from './LoadError';
import { membersKey, sortMembers } from './presence';

export const PRESENCE_COLORS: Record<PresenceStatus, string> = {
  online: 'var(--ok)',
  afk: '#e0a100',
  offline: '#9aa1ab',
};
const LABELS: Record<PresenceStatus, string> = { online: 'online', afk: 'AFK', offline: 'offline' };

export function MembersPanel({
  chatId,
  myUserId,
  width,
  onWidthChange,
}: {
  chatId: string;
  myUserId: string;
  width: number;
  onWidthChange: (width: number) => void;
}) {
  const members = useQuery({
    queryKey: membersKey(chatId),
    queryFn: () => api.members(chatId),
    // `presence` events keep it fresh; reloaded on (re)connect (see App).
    staleTime: Infinity,
  });

  return (
    <aside className="members">
      <ResizeHandle width={width} onChange={onWidthChange} />
      <div className="members-scroll">
        <h2>Members{members.data ? ` · ${members.data.length}` : ''}</h2>
        {members.isPending && <p className="muted">Loading…</p>}
        {members.isError && !members.data && (
          <LoadError what="members" onRetry={() => void members.refetch()} />
        )}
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
              {user.id !== myUserId && <FriendButton member={{ user, role, status }} />}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

/** "+ Friend" next to members who aren't friends yet (requests from a room's member list). */
function FriendButton({ member }: { member: ChatMember }) {
  const qc = useQueryClient();
  const contacts = useQuery({ queryKey: ['friends'], queryFn: api.friends });
  const send = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.sendFriendRequest(member.user.username, ''),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['friends'] }),
  });
  const data = contacts.data;
  if (!data) return null;
  const id = member.user.id;
  if (data.friends.some((f) => f.user.id === id) || data.blocked.some((u) => u.id === id)) {
    return null;
  }
  if (data.outgoing.some((r) => r.user.id === id)) {
    return (
      <span className="muted" title="Friend request sent">
        requested
      </span>
    );
  }
  return (
    <>
      <button
        className="link"
        style={{ marginLeft: member.role === 'member' ? 'auto' : 4, fontSize: 12 }}
        onClick={() => send.mutate()}
        disabled={send.isPending}
        title={`Send ${member.user.username} a friend request`}
      >
        + Friend
      </button>
      {/* Visible, not just a tooltip: e.g. a generic refusal when you've been blocked. */}
      {send.error && (
        <span className="error member-error" role="alert">
          {send.error.message}
        </span>
      )}
    </>
  );
}

export const MEMBERS_WIDTH = { min: 180, max: 520, default: 220 };
const clampWidth = (w: number) =>
  Math.round(Math.min(MEMBERS_WIDTH.max, Math.max(MEMBERS_WIDTH.min, w)));

/**
 * Drag handle on the panel's left edge. The panel sits at the right edge of
 * the window, so its width is the distance from the pointer to that edge.
 * Arrow keys nudge it; double-click resets it.
 */
function ResizeHandle({ width, onChange }: { width: number; onChange: (w: number) => void }) {
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const onMove = (ev: PointerEvent) => onChange(clampWidth(window.innerWidth - ev.clientX));
    const onUp = () => {
      document.body.classList.remove('resizing');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // The panel grows to the left, so ← makes it wider.
    if (e.key === 'ArrowLeft') onChange(clampWidth(width + 16));
    else if (e.key === 'ArrowRight') onChange(clampWidth(width - 16));
    else return;
    e.preventDefault();
  };
  return (
    <div
      className="resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize members panel"
      aria-valuenow={width}
      aria-valuemin={MEMBERS_WIDTH.min}
      aria-valuemax={MEMBERS_WIDTH.max}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(MEMBERS_WIDTH.default)}
    />
  );
}
