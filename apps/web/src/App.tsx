import type { PublicUser } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import { ChatView } from './ChatView';
import { MembersPanel } from './MembersPanel';
import { addMessage } from './messages';
import { applyPresence, trackActivity } from './presence';
import { RealtimeClient, type RealtimeStatus } from './ws';

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24, maxWidth: 1000 }}>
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
  const realtime = useRealtime();
  const chats = useQuery({ queryKey: ['chats'], queryFn: api.chats });
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['messages'] });
      qc.removeQueries({ queryKey: ['chats'] });
      qc.setQueryData(['me'], null);
    },
  });
  const chat = chats.data?.[0];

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
      {chat && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <ChatView chat={chat} myUserId={user.id} />
          </div>
          <MembersPanel chatId={chat.id} myUserId={user.id} />
        </div>
      )}
    </>
  );
}

/** Keeps one WebSocket open while signed in and applies its events to the cache. */
function useRealtime(): RealtimeStatus {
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
        // Reconnected: messages may have been missed while offline, so reload.
        if (wasOpen) void qc.invalidateQueries({ queryKey: ['messages'] });
        wasOpen = true;
      },
      onEvent: (event) => {
        if (event.type === 'message.new') addMessage(qc, event.message);
        else if (event.type === 'presence') applyPresence(qc, event.userId, event.status);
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
  }, [qc]);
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
