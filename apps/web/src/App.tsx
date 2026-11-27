import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import { RealtimeClient, type RealtimeStatus } from './ws';

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24, maxWidth: 360 }}>
      <h1>Chat</h1>
      {me.isPending ? (
        <p>Loading…</p>
      ) : me.data ? (
        <SignedIn username={me.data.username} />
      ) : (
        <AuthForm />
      )}
    </main>
  );
}

function SignedIn({ username }: { username: string }) {
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => qc.setQueryData(['me'], null),
  });
  const realtime = useRealtimeStatus();
  return (
    <>
      <p>
        Signed in as <strong>{username}</strong>
      </p>
      <p>Realtime: {realtime}</p>
      <button onClick={() => logout.mutate()} disabled={logout.isPending}>
        Sign out
      </button>
    </>
  );
}

/** Keeps a WebSocket open while signed in. */
function useRealtimeStatus(): RealtimeStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  useEffect(() => {
    const client = new RealtimeClient({
      onStatus: setStatus,
      // Signed out from another place: re-check who we are.
      onSessionEnded: () => void qc.invalidateQueries({ queryKey: ['me'] }),
    });
    client.start();
    return () => client.stop();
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
