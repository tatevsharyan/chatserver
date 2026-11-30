import type { ChatSummary, PublicUser } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api } from './api';
import { ChatView } from './ChatView';
import { MembersPanel } from './MembersPanel';
import { RoomActions } from './RoomActions';
import { Sidebar } from './Sidebar';
import { addMessage } from './messages';
import { applyPresence, trackActivity } from './presence';
import { RealtimeClient, type RealtimeStatus } from './ws';

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24, maxWidth: 1200 }}>
      {me.isPending ? (
        <p>Loading…</p>
      ) : me.data ? (
        <SignedIn user={me.data} />
      ) : (
        <>
          <h1>Chat</h1>
          <AuthForm />
        </>
      )}
    </main>
  );
}

function SignedIn({ user }: { user: PublicUser }) {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string>();
  const realtime = useRealtime(user.id, setNotice);
  const chats = useQuery({ queryKey: ['chats'], queryFn: api.chats });
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      // Nothing of this user's may outlive the session in memory.
      qc.clear();
      qc.setQueryData(['me'], null);
    },
  });
  const [selectedId, setSelectedId] = useState<string>();
  // Falls back to the first room when the selected one is gone (left, or not loaded yet).
  const chat = chats.data?.find((c) => c.id === selectedId) ?? chats.data?.[0];

  return (
    <>
      <header style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <h1 style={{ margin: 0, flex: 1 }}>Chat</h1>
        <span>
          <strong>{user.username}</strong>{' '}
          <span style={{ color: realtime === 'open' ? 'green' : '#b60' }}>● {realtime}</span>
        </span>
        <button onClick={() => logout.mutate()} disabled={logout.isPending}>
          Sign out
        </button>
      </header>
      {chats.isError && <p style={{ color: 'crimson' }}>Could not load chats.</p>}
      {notice && (
        <p role="status" style={styles.notice}>
          {notice}{' '}
          <button onClick={() => setNotice(undefined)} aria-label="Dismiss">
            ✕
          </button>
        </p>
      )}
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <Sidebar chats={chats.data ?? []} selectedId={chat?.id} onSelect={setSelectedId} />
        <div style={{ flex: 1, minWidth: 0 }}>
          {chat ? (
            <ChatView
              key={chat.id}
              chat={chat}
              myUserId={user.id}
              actions={<RoomActions chat={chat} myUserId={user.id} />}
            />
          ) : (
            chats.data && <p style={{ color: '#777' }}>Pick a room on the left, or create one.</p>
          )}
        </div>
        {chat && <MembersPanel chatId={chat.id} myUserId={user.id} />}
      </div>
    </>
  );
}

/** Keeps one WebSocket open while signed in and applies its events to the cache. */
function useRealtime(myUserId: string, notify: (text: string) => void): RealtimeStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  useEffect(() => {
    let wasOpen = false;
    const client = new RealtimeClient({
      onStatus: (s) => {
        setStatus(s);
        if (s !== 'open') return;
        // Presence is only pushed on change, so take a fresh snapshot on every open.
        void qc.invalidateQueries({ queryKey: ['members'] });
        // Reconnected: events may have been missed while offline, so reload.
        if (wasOpen) {
          for (const key of ['messages', 'chats', 'invites', 'catalog']) {
            void qc.invalidateQueries({ queryKey: [key] });
          }
        }
        wasOpen = true;
      },
      onEvent: (event) => {
        if (event.type === 'message.new') addMessage(qc, event.message);
        else if (event.type === 'presence') applyPresence(qc, event.userId, event.status);
        else if (event.type === 'membership') {
          if (event.change === 'banned' && event.userId === myUserId) {
            // Removed from a room: say so, and drop what we cached of it.
            const name = qc
              .getQueryData<ChatSummary[]>(['chats'])
              ?.find((c) => c.id === event.chatId)?.name;
            notify(`You were removed from #${name ?? 'a room'}.`);
            qc.removeQueries({ queryKey: ['messages', event.chatId] });
            qc.removeQueries({ queryKey: ['members', event.chatId] });
          }
          // Membership, roles, settings or invitations changed: refresh the lists.
          void qc.invalidateQueries({ queryKey: ['chats'] });
          void qc.invalidateQueries({ queryKey: ['roomInvites', event.chatId] });
          void qc.invalidateQueries({ queryKey: ['roomBans', event.chatId] });
          void qc.invalidateQueries({ queryKey: ['members', event.chatId] });
          // History may have moved on while I was out of the room.
          void qc.invalidateQueries({ queryKey: ['messages', event.chatId] });
          void qc.invalidateQueries({ queryKey: ['catalog'] });
          void qc.invalidateQueries({ queryKey: ['invites'] });
        }
      },
      // Signed out from another place: re-check who we are.
      onSessionEnded: () => void qc.invalidateQueries({ queryKey: ['me'] }),
    });
    client.start();
    const stopTracking = trackActivity(() => client.send({ type: 'activity' }));
    return () => {
      stopTracking();
      client.stop();
    };
  }, [qc, myUserId, notify]);
  return status;
}

function AuthForm() {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);

  const submit = useMutation({
    mutationFn: () =>
      mode === 'login'
        ? api.login({ email, password, remember })
        : api.register({ email, username, password, remember }),
    onSuccess: (user) => qc.setQueryData(['me'], user),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit.mutate();
  };

  const field = { display: 'block', width: '100%', marginBottom: 8, padding: 6 } as const;

  return (
    <form onSubmit={onSubmit}>
      <h2>{mode === 'login' ? 'Sign in' : 'Register'}</h2>
      <input
        style={field}
        type="email"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      {mode === 'register' && (
        <input
          style={field}
          placeholder="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
        />
      )}
      <input
        style={field}
        type="password"
        placeholder="Password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      <label style={{ display: 'block', marginBottom: 8 }}>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />{' '}
        Keep me signed in
      </label>
      {submit.error && <p style={{ color: 'crimson' }}>{submit.error.message}</p>}
      <button type="submit" disabled={submit.isPending}>
        {mode === 'login' ? 'Sign in' : 'Register'}
      </button>{' '}
      <button type="button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? 'Need an account?' : 'Have an account?'}
      </button>
    </form>
  );
}

const styles = {
  notice: {
    background: '#fff4e0',
    border: '1px solid #f0c674',
    borderRadius: 6,
    padding: '6px 10px',
    margin: '0 0 12px',
  },
} satisfies Record<string, CSSProperties>;
