import {
  ROOM_DESCRIPTION_MAX,
  ROOM_NAME_MAX,
  type ChatMember,
  type ChatSummary,
} from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api } from './api';
import { PRESENCE_COLORS } from './MembersPanel';
import { membersKey } from './presence';

const TABS = ['Members', 'Admins', 'Banned', 'Invitations', 'Settings'] as const;
type Tab = (typeof TABS)[number];

/**
 * Manage Room modal (owner and admins). The buttons only mirror the server's
 * rules (§8); every action is checked again on the server.
 */
export function ManageRoom({
  chat,
  myUserId,
  onClose,
}: {
  chat: ChatSummary;
  myUserId: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>('Members');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div style={styles.backdrop} onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Manage #${chat.name}`}
        style={styles.modal}
        onClick={(e) => e.stopPropagation()}
      >
        <header style={styles.header}>
          <strong style={{ flex: 1 }}>Manage #{chat.name}</strong>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <nav style={styles.tabs}>
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              style={{ ...styles.tab, ...(t === tab ? styles.activeTab : {}) }}
            >
              {t}
            </button>
          ))}
        </nav>
        <div style={styles.body}>
          {tab === 'Members' && <MembersTab chat={chat} myUserId={myUserId} adminsOnly={false} />}
          {tab === 'Admins' && <MembersTab chat={chat} myUserId={myUserId} adminsOnly />}
          {tab === 'Banned' && <BannedTab chat={chat} />}
          {tab === 'Invitations' && <InvitationsTab chat={chat} />}
          {tab === 'Settings' && <SettingsTab chat={chat} onSaved={() => setTab('Members')} />}
        </div>
      </div>
    </div>
  );
}

function MembersTab({
  chat,
  myUserId,
  adminsOnly,
}: {
  chat: ChatSummary;
  myUserId: string;
  adminsOnly: boolean;
}) {
  const qc = useQueryClient();
  const members = useQuery({
    queryKey: membersKey(chat.id),
    queryFn: () => api.members(chat.id),
    staleTime: Infinity,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: membersKey(chat.id) });
  const grant = useMutation({
    mutationFn: (userId: string) => api.makeAdmin(chat.id, userId),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (userId: string) => api.removeAdmin(chat.id, userId),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.ban(chat.id, userId),
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: ['roomBans', chat.id] });
    },
  });
  const canManage = chat.role !== 'member';
  // §8: admins remove plain members; the owner removes anyone but themselves (Q2, R6).
  const canRemove = (m: ChatMember) =>
    m.role === 'member' || (m.role === 'admin' && chat.role === 'owner');
  const error = grant.error ?? revoke.error ?? remove.error;

  const list = (members.data ?? []).filter((m) => !adminsOnly || m.role !== 'member');
  const order = { owner: 0, admin: 1, member: 2 } as const;
  list.sort(
    (a, b) => order[a.role] - order[b.role] || a.user.username.localeCompare(b.user.username),
  );

  return (
    <>
      {error && <p style={styles.error}>{error.message}</p>}
      {members.isPending && <p style={styles.muted}>Loading…</p>}
      <table style={styles.table}>
        <tbody>
          {list.map((m: ChatMember) => (
            <tr key={m.user.id}>
              <td style={styles.cell}>
                <span style={{ ...styles.dot, background: PRESENCE_COLORS[m.status] }} />{' '}
                {m.user.username}
                {m.user.id === myUserId && ' (you)'}
              </td>
              <td style={{ ...styles.cell, ...styles.muted }}>{m.role}</td>
              <td style={{ ...styles.cell, textAlign: 'right' }}>
                {canManage && m.role === 'member' && (
                  <button onClick={() => grant.mutate(m.user.id)} disabled={grant.isPending}>
                    Make admin
                  </button>
                )}
                {canManage && m.role === 'admin' && (
                  <button onClick={() => revoke.mutate(m.user.id)} disabled={revoke.isPending}>
                    {m.user.id === myUserId ? 'Step down' : 'Remove admin'}
                  </button>
                )}{' '}
                {canManage && m.user.id !== myUserId && canRemove(m) && (
                  <button
                    onClick={() => {
                      if (
                        confirm(
                          `Remove ${m.user.username}? They will be banned from #${chat.name} until unbanned.`,
                        )
                      ) {
                        remove.mutate(m.user.id);
                      }
                    }}
                    disabled={remove.isPending}
                  >
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function BannedTab({ chat }: { chat: ChatSummary }) {
  const qc = useQueryClient();
  const bans = useQuery({
    queryKey: ['roomBans', chat.id],
    queryFn: () => api.roomBans(chat.id),
  });
  const unban = useMutation({
    mutationFn: (userId: string) => api.unban(chat.id, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['roomBans', chat.id] });
    },
  });

  return (
    <>
      {unban.error && <p style={styles.error}>{unban.error.message}</p>}
      {bans.isError && <p style={styles.error}>Could not load bans.</p>}
      {bans.data?.length === 0 && <p style={styles.muted}>Nobody is banned.</p>}
      <table style={styles.table}>
        <tbody>
          {bans.data?.map((b) => (
            <tr key={b.user.id}>
              <td style={styles.cell}>{b.user.username}</td>
              <td style={{ ...styles.cell, ...styles.muted }}>
                by {b.bannedBy?.username ?? 'deleted user'},{' '}
                {new Date(b.createdAt).toLocaleString()}
              </td>
              <td style={{ ...styles.cell, textAlign: 'right' }}>
                <button onClick={() => unban.mutate(b.user.id)} disabled={unban.isPending}>
                  Unban
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={styles.muted}>
        Unbanning doesn’t add them back: they can rejoin a public room, or need a new invitation to
        a private one.
      </p>
    </>
  );
}

function InvitationsTab({ chat }: { chat: ChatSummary }) {
  const qc = useQueryClient();
  const isPrivate = chat.visibility === 'private';
  const invites = useQuery({
    queryKey: ['roomInvites', chat.id],
    queryFn: () => api.roomInvites(chat.id),
    enabled: isPrivate,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['roomInvites', chat.id] });
  const [username, setUsername] = useState('');
  const invite = useMutation({
    mutationFn: () => api.invite(chat.id, username.trim()),
    onSuccess: () => {
      setUsername('');
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (userId: string) => api.revokeInvite(chat.id, userId),
    onSuccess: refresh,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (username.trim()) invite.mutate();
  };

  if (!isPrivate) {
    return <p style={styles.muted}>This room is public: anyone can join from the catalog.</p>;
  }
  const error = invite.error ?? revoke.error;
  return (
    <>
      <form onSubmit={submit} style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <input
          placeholder="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <button type="submit" disabled={invite.isPending}>
          Invite
        </button>
      </form>
      {error && <p style={styles.error}>{error.message}</p>}
      {invites.data?.length === 0 && <p style={styles.muted}>No pending invitations.</p>}
      <table style={styles.table}>
        <tbody>
          {invites.data?.map((inv) => (
            <tr key={inv.user.id}>
              <td style={styles.cell}>{inv.user.username}</td>
              <td style={{ ...styles.cell, ...styles.muted }}>
                by {inv.invitedBy?.username ?? 'deleted user'},{' '}
                {new Date(inv.createdAt).toLocaleString()}
              </td>
              <td style={{ ...styles.cell, textAlign: 'right' }}>
                <button onClick={() => revoke.mutate(inv.user.id)} disabled={revoke.isPending}>
                  Revoke
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function SettingsTab({ chat, onSaved }: { chat: ChatSummary; onSaved: () => void }) {
  const qc = useQueryClient();
  const isOwner = chat.role === 'owner';
  const [name, setName] = useState(chat.name ?? '');
  const [description, setDescription] = useState(chat.description ?? '');
  const [isPrivate, setIsPrivate] = useState(chat.visibility === 'private');
  const save = useMutation({
    mutationFn: () =>
      api.updateRoom(chat.id, {
        name,
        description,
        visibility: isPrivate ? 'private' : 'public',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      onSaved();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {!isOwner && <p style={styles.muted}>Only the owner can change these settings.</p>}
      <label>
        Name
        <input
          style={styles.input}
          value={name}
          maxLength={ROOM_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          disabled={!isOwner}
          required
        />
      </label>
      <label>
        Description
        <textarea
          style={styles.input}
          value={description}
          maxLength={ROOM_DESCRIPTION_MAX}
          onChange={(e) => setDescription(e.target.value)}
          disabled={!isOwner}
          rows={3}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={isPrivate}
          onChange={(e) => setIsPrivate(e.target.checked)}
          disabled={!isOwner}
        />{' '}
        Private (invite only). Members stay either way; going public drops pending invitations.
      </label>
      {save.error && <p style={styles.error}>{save.error.message}</p>}
      {isOwner && (
        <div>
          <button type="submit" disabled={save.isPending}>
            Save
          </button>
        </div>
      )}
    </form>
  );
}

const styles = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.35)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  modal: {
    background: '#fff',
    borderRadius: 8,
    width: 'min(560px, calc(100vw - 32px))',
    maxHeight: '80vh',
    display: 'flex',
    flexDirection: 'column',
    boxShadow: '0 8px 30px rgba(0,0,0,0.25)',
  },
  header: { display: 'flex', alignItems: 'center', padding: '10px 14px' },
  tabs: { display: 'flex', gap: 2, borderBottom: '1px solid #ddd', padding: '0 10px' },
  tab: {
    border: 'none',
    background: 'none',
    padding: '6px 10px',
    cursor: 'pointer',
    font: 'inherit',
    borderBottom: '2px solid transparent',
  },
  activeTab: { borderBottom: '2px solid #36c', fontWeight: 600 },
  body: { padding: 14, overflowY: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse' },
  cell: { padding: '4px 6px', borderBottom: '1px solid #f0f0f0' },
  dot: { display: 'inline-block', width: 9, height: 9, borderRadius: '50%' },
  input: { display: 'block', width: '100%', boxSizing: 'border-box', font: 'inherit', padding: 4 },
  muted: { color: '#777', fontSize: 13 },
  error: { color: 'crimson', fontSize: 13 },
} satisfies Record<string, CSSProperties>;
