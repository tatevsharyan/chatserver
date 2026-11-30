import type { ChatSummary } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import type { Route } from './route';

interface Props {
  chats: ChatSummary[];
  route: Route;
  /** The room shown in the centre, if any. */
  openChatId: string | undefined;
  onOpenRoom: (chatId: string) => void;
  onNewRoom: () => void;
  onBrowse: () => void;
}

/**
 * Invitations, then two accordion sections: Rooms and Contacts. While a room
 * is open, Rooms is expanded and Contacts collapsed (DMs reverse this in step 10).
 * The user can still toggle either by hand.
 */
export function Sidebar({ chats, route, openChatId, onOpenRoom, onNewRoom, onBrowse }: Props) {
  const rooms = chats.filter((c) => c.kind === 'room');
  const [open, setOpen] = useState({ rooms: true, contacts: false });
  const inRoom = route.page === 'room';
  useEffect(() => {
    if (inRoom) setOpen({ rooms: true, contacts: false });
  }, [inRoom]);

  return (
    <aside className="sidebar">
      <Invitations onJoined={onOpenRoom} />

      <Section
        title="Rooms"
        count={rooms.length}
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
                className={`room-link${c.id === openChatId ? ' selected' : ''}`}
                onClick={() => onOpenRoom(c.id)}
                title={c.description ?? undefined}
              >
                <span aria-hidden>{c.visibility === 'private' ? '🔒' : '#'}</span>
                {c.name}
              </button>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Contacts"
        open={open.contacts}
        onToggle={() => setOpen({ ...open, contacts: !open.contacts })}
      >
        <p className="muted" style={{ padding: '0 8px' }}>
          Friends and direct messages arrive in step 10.
        </p>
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

function Section({
  title,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  count?: number;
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
