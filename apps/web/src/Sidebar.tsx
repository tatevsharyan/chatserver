import type { ChatSummary } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { useOpenDm } from './dm';
import { PRESENCE_COLORS } from './MembersPanel';
import { formatUnread } from './unread';

interface Props {
  chats: ChatSummary[];
  /** The room or DM shown in the centre, if any. */
  openChat: ChatSummary | undefined;
  onOpenRoom: (chatId: string) => void;
  onNewRoom: () => void;
  onBrowse: () => void;
  onContacts: () => void;
}

/**
 * Invitations, then two accordion sections: Rooms and Contacts. While a room
 * is open, Rooms is expanded and Contacts collapsed; a DM reverses that.
 * The user can still toggle either by hand.
 */
export function Sidebar({ chats, openChat, onOpenRoom, onNewRoom, onBrowse, onContacts }: Props) {
  const rooms = chats.filter((c) => c.kind === 'room');
  const unreadIn = (kind: 'room' | 'dm') =>
    chats.filter((c) => c.kind === kind).reduce((n, c) => n + c.unread, 0);
  const openChatId = openChat?.id;
  const [open, setOpen] = useState({ rooms: true, contacts: true });
  const openKind = openChat?.kind;
  useEffect(() => {
    if (openKind === 'room') setOpen({ rooms: true, contacts: false });
    if (openKind === 'dm') setOpen({ rooms: false, contacts: true });
  }, [openKind, openChatId]);

  return (
    <aside className="sidebar">
      <Invitations onJoined={onOpenRoom} />

      <Section
        title="Rooms"
        count={rooms.length}
        unread={unreadIn('room')}
        open={open.rooms}
        onToggle={() => setOpen({ ...open, rooms: !open.rooms })}
      >
        {rooms.length === 0 && (
          <p className="muted" style={{ padding: '0 8px' }}>
            No rooms yet.{' '}
            <button className="link" onClick={onBrowse}>
              Browse public rooms
            </button>
          </p>
        )}
        <ul className="plain-list">
          {rooms.map((c) => (
            <li key={c.id}>
              <button
                className={roomLinkClass(c.id === openChatId, c.unread)}
                onClick={() => onOpenRoom(c.id)}
                title={c.description ?? undefined}
              >
                <span aria-hidden>{c.visibility === 'private' ? '🔒' : '#'}</span>
                <span className="name">{c.name}</span>
                <UnreadBadge n={c.unread} />
              </button>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Contacts"
        unread={unreadIn('dm')}
        open={open.contacts}
        onToggle={() => setOpen({ ...open, contacts: !open.contacts })}
      >
        <Contacts
          chats={chats}
          openChatId={openChatId}
          onOpenChat={onOpenRoom}
          onContacts={onContacts}
        />
      </Section>

      <div className="sidebar-foot">
        <button className="primary" onClick={onNewRoom}>
          + New room
        </button>
        <button onClick={onBrowse}>Browse</button>
      </div>
    </aside>
  );
}

/** Friends (click to open the DM), then old DMs that are read-only now (R5). */
function Contacts({
  chats,
  openChatId,
  onOpenChat,
  onContacts,
}: {
  chats: ChatSummary[];
  openChatId: string | undefined;
  onOpenChat: (chatId: string) => void;
  onContacts: () => void;
}) {
  const contacts = useQuery({ queryKey: ['friends'], queryFn: api.friends });
  const openDm = useOpenDm(onOpenChat);
  const friends = contacts.data?.friends ?? [];
  const friendIds = new Set(friends.map((f) => f.user.id));
  const frozen = chats.filter(
    (c) => c.kind === 'dm' && !(c.dm?.peer && friendIds.has(c.dm.peer.id)),
  );
  const incoming = contacts.data?.incoming.length ?? 0;
  const unreadOf = (chatId: string | null) =>
    (chatId && chats.find((c) => c.id === chatId)?.unread) || 0;

  return (
    <>
      {incoming > 0 && (
        <button className="room-link" onClick={onContacts}>
          <span className="badge">{incoming}</span> friend request{incoming === 1 ? '' : 's'}
        </button>
      )}
      {contacts.data && friends.length === 0 && frozen.length === 0 && (
        <p className="muted" style={{ padding: '0 8px' }}>
          No contacts yet.{' '}
          <button className="link" onClick={onContacts}>
            Add a friend
          </button>
        </p>
      )}
      {openDm.error && <p className="error">{openDm.error.message}</p>}
      <ul className="plain-list">
        {friends.map((f) => (
          <li key={f.user.id}>
            <button
              className={roomLinkClass(
                !!f.dmChatId && f.dmChatId === openChatId,
                unreadOf(f.dmChatId),
              )}
              onClick={() => (f.dmChatId ? onOpenChat(f.dmChatId) : openDm.mutate(f.user.id))}
              disabled={openDm.isPending}
              title={f.status}
            >
              <span className="dot" style={{ background: PRESENCE_COLORS[f.status] }} />
              <span className="name">{f.user.username}</span>
              {f.status !== 'online' && (
                <span className="muted presence-label">
                  {f.status === 'afk' ? 'AFK' : 'offline'}
                </span>
              )}
              <UnreadBadge n={unreadOf(f.dmChatId)} />
            </button>
          </li>
        ))}
        {frozen.map((c) => (
          <li key={c.id}>
            <button
              className={`${roomLinkClass(c.id === openChatId, c.unread)} muted`}
              onClick={() => onOpenChat(c.id)}
              title="Read-only: you're no longer friends, or one of you blocked the other"
            >
              <span className="dot" style={{ background: 'transparent', border: '1px solid' }} />
              <span className="name">{c.dm?.peer?.username ?? 'deleted user'}</span>
              <UnreadBadge n={c.unread} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function roomLinkClass(selected: boolean, unread: number): string {
  return `room-link${selected ? ' selected' : ''}${unread > 0 ? ' has-unread' : ''}`;
}

function UnreadBadge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="unread" aria-label={`${formatUnread(n)} unread`}>
      {formatUnread(n)}
    </span>
  );
}

function Section({
  title,
  count,
  unread = 0,
  open,
  onToggle,
  children,
}: {
  title: string;
  count?: number;
  /** Shown on the header while collapsed, so nothing unread is hidden. */
  unread?: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="section">
      <button className="section-head" onClick={onToggle} aria-expanded={open}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        {title}
        {count !== undefined && <span className="muted count">{count}</span>}
        {!open && <UnreadBadge n={unread} />}
      </button>
      {open && children}
    </section>
  );
}

function Invitations({ onJoined }: { onJoined: (chatId: string) => void }) {
  const qc = useQueryClient();
  const invitations = useQuery({ queryKey: ['invites'], queryFn: api.invitations });
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['invites'] }),
      qc.invalidateQueries({ queryKey: ['chats'] }),
    ]);
  const accept = useMutation({
    mutationFn: api.join,
    onSuccess: async (chat) => {
      await refresh();
      onJoined(chat.id);
    },
  });
  const decline = useMutation({ mutationFn: api.declineInvite, onSuccess: refresh });

  if (!invitations.data?.length) return null;
  const error = accept.error ?? decline.error;
  return (
    <section className="section">
      <div className="section-head">Invitations</div>
      {error && <p className="error">{error.message}</p>}
      {invitations.data.map((inv) => (
        <div key={inv.room.id} className="invite-card">
          <div style={{ flex: 1, minWidth: 0 }}>
            🔒 <strong>{inv.room.name}</strong>
            <div className="muted">from {inv.invitedBy?.username ?? 'deleted user'}</div>
          </div>
          <button onClick={() => accept.mutate(inv.room.id)} disabled={accept.isPending}>
            Join
          </button>
          <button
            onClick={() => decline.mutate(inv.room.id)}
            disabled={decline.isPending}
            aria-label={`Decline invitation to ${inv.room.name}`}
          >
            ✕
          </button>
        </div>
      ))}
    </section>
  );
}
