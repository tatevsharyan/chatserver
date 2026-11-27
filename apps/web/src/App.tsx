import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';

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
  return (
    <>
      <p>
        Signed in as <strong>{username}</strong>
      </p>
      <button onClick={() => logout.mutate()} disabled={logout.isPending}>
        Sign out
      </button>
    </>
  );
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
