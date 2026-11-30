import { ROOM_NAME_MAX, type ChatSummary } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type CSSProperties, type FormEvent } from 'react';
import { api } from './api';

interface Props {
  chats: ChatSummary[];
  selectedId: string | undefined;
  onSelect: (chatId: string) => void;
}

/** Rooms I'm in, pending invitations, create-room form and the public catalog. */
export function Sidebar({ chats, selectedId, onSelect }: Props) {
  const [panel, setPanel] = useState<'none' | 'create' | 'browse'>('none');
  const toggle = (p: 'create' | 'browse') => setPanel(panel === p ? 'none' : p);

  return (
    <nav style={styles.sidebar}>
      <h2 style={styles.title}>Rooms</h2>
      {chats.length === 0 && (
        <p style={styles.muted}>You’re not in any rooms yet. Create one or browse public rooms.</p>
      )}
      <ul style={styles.list}>
        {chats.map((c) => (
          <li key={c.id}>
            <button
              style={{ ...styles.room, ...(c.id === selectedId ? styles.selected : {}) }}
              onClick={() => onSelect(c.id)}
            >
              {c.visibility === 'private' ? '🔒' : '#'} {c.name}
            </button>
          </li>
        ))}
      </ul>

      <Invitations onJoined={onSelect} />

      <div style={styles.buttons}>
        <button onClick={() => toggle('create')}>+ New room</button>
        <button onClick={() => toggle('browse')}>Browse</button>
      </div>
      {panel === 'create' && (
        <CreateRoom
          onCreated={(id) => {
            setPanel('none');
            onSelect(id);
          }}
        />
      )}
      {panel === 'browse' && <Catalog onJoined={onSelect} />}
    </nav>
  );
}

function CreateRoom({ onCreated }: { onCreated: (chatId: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api.createRoom({ name, description, visibility: isPrivate ? 'private' : 'public' }),
    onSuccess: (chat) => {
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      onCreated(chat.id);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <form onSubmit={submit} style={styles.box}>
      <input
        style={styles.input}
        placeholder="name (letters, digits, _ -)"
        value={name}
        maxLength={ROOM_NAME_MAX}
        onChange={(e) => setName(e.target.value)}
        required
      />
      <input
        style={styles.input}
        placeholder="description (optional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <label style={styles.muted}>
        <input
          type="checkbox"
          checked={isPrivate}
          onChange={(e) => setIsPrivate(e.target.checked)}
        />{' '}
        Private (invite only)
      </label>
      {create.error && <p style={styles.error}>{create.error.message}</p>}
      <button type="submit" disabled={create.isPending}>
        Create
      </button>
    </form>
  );
}

function Catalog({ onJoined }: { onJoined: (chatId: string) => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const rooms = useQuery({ queryKey: ['catalog', q.trim()], queryFn: () => api.catalog(q.trim()) });
  const join = useMutation({
    mutationFn: api.join,
    onSuccess: (chat) => {
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      onJoined(chat.id);
    },
  });

  return (
    <div style={styles.box}>
      <input
        style={styles.input}
        placeholder="Search public rooms"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {rooms.isError && <p style={styles.error}>Could not load rooms.</p>}
      {rooms.data?.length === 0 && <p style={styles.muted}>No rooms found.</p>}
      {join.error && <p style={styles.error}>{join.error.message}</p>}
      <ul style={styles.list}>
        {rooms.data?.map((r) => (
          <li key={r.id} style={styles.catalogItem}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>#{r.name}</strong> <span style={styles.muted}>{r.memberCount} 👤</span>
              {r.description && <div style={styles.muted}>{r.description}</div>}
            </div>
            {r.joined ? (
              <button onClick={() => onJoined(r.id)}>Open</button>
            ) : r.banned ? (
              <span style={styles.error} title="An admin removed you from this room">
                banned
              </span>
            ) : (
              <button onClick={() => join.mutate(r.id)} disabled={join.isPending}>
                Join
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Invitations({ onJoined }: { onJoined: (chatId: string) => void }) {
  const qc = useQueryClient();
  const invitations = useQuery({ queryKey: ['invites'], queryFn: api.invitations });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['invites'] });
    void qc.invalidateQueries({ queryKey: ['chats'] });
  };
  const accept = useMutation({
    mutationFn: api.join,
    onSuccess: (chat) => {
      refresh();
      onJoined(chat.id);
    },
  });
  const decline = useMutation({ mutationFn: api.declineInvite, onSuccess: refresh });

  if (!invitations.data?.length) return null;
  return (
    <div style={styles.box}>
      <h3 style={styles.title}>Invitations</h3>
      {(accept.error ?? decline.error) && (
        <p style={styles.error}>{(accept.error ?? decline.error)!.message}</p>
      )}
      <ul style={styles.list}>
        {invitations.data.map((inv) => (
          <li key={inv.room.id} style={styles.catalogItem}>
            <div style={{ flex: 1, minWidth: 0 }}>
              🔒 <strong>{inv.room.name}</strong>
              <div style={styles.muted}>from {inv.invitedBy?.username ?? 'deleted user'}</div>
            </div>
            <button onClick={() => accept.mutate(inv.room.id)} disabled={accept.isPending}>
              Join
            </button>
            <button onClick={() => decline.mutate(inv.room.id)} disabled={decline.isPending}>
              ✕
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const styles = {
  sidebar: {
    width: 220,
    flex: 'none',
    height: '70vh',
    overflowY: 'auto',
    border: '1px solid #ccc',
    borderRadius: 6,
    padding: '8px 12px',
    boxSizing: 'border-box',
  },
  title: { fontSize: 14, margin: '0 0 8px' },
  list: { listStyle: 'none', margin: 0, padding: 0 },
  room: {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    border: 'none',
    background: 'none',
    padding: '4px 6px',
    borderRadius: 4,
    cursor: 'pointer',
    font: 'inherit',
  },
  selected: { background: '#e3ecff', fontWeight: 600 },
  buttons: { display: 'flex', gap: 6, margin: '12px 0 8px' },
  box: { display: 'flex', flexDirection: 'column', gap: 6, margin: '8px 0' },
  input: { padding: 4, font: 'inherit' },
  catalogItem: { display: 'flex', gap: 6, alignItems: 'center', padding: '4px 0' },
  muted: { color: '#777', fontSize: 13 },
  error: { color: 'crimson', fontSize: 13, margin: 0 },
} satisfies Record<string, CSSProperties>;
