import type { PublicUser } from '@chat/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api } from './api';
import { CatalogPage } from './CatalogPage';
import { ChatView } from './ChatView';
import { ContactsPage } from './ContactsPage';
import { CreateRoomModal } from './CreateRoomModal';
import { ChangePasswordModal } from './ChangePasswordModal';
import { DeleteAccountModal } from './DeleteAccountModal';
import { MEMBERS_WIDTH, MembersPanel } from './MembersPanel';
import { ResetPasswordPage } from './ResetPasswordPage';
import { RoomActions } from './RoomActions';
import { SessionsPage } from './SessionsPage';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { useRoute } from './route';
import { formatUnread } from './unread';
import { useRealtime } from './useRealtime';

export function App() {
  const qc = useQueryClient();
  const [route, navigate] = useRoute();
  const [authNotice, setAuthNotice] = useState<string>();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });

  // The reset link works signed in or out; afterwards every session is gone.
  if (route.page === 'reset') {
    return (
      <ResetPasswordPage
        token={route.token}
        onDone={() => {
          forgetAccount(qc);
          setAuthNotice('Password changed. Sign in with your new password.');
          navigate({ page: 'home' }, true);
        }}
      />
    );
  }
  if (me.isPending) return <p style={{ padding: 24 }}>Loading…</p>;
  return me.data ? <SignedIn user={me.data} /> : <AuthForm notice={authNotice} />;
}

/** After signing out (or losing the session): nothing of this account stays in memory. */
function forgetAccount(qc: QueryClient) {
  qc.clear();
  qc.setQueryData(['me'], null);
  document.title = 'Chat';
  window.history.replaceState(null, '', '#/');
}

/**
 * Main layout (DESIGN.md §11 step 9): top menu, sidebar with rooms + contacts,
 * centre page (chat, catalog, …), members on the right when a room is open.
 */
function SignedIn({ user }: { user: PublicUser }) {
  const qc = useQueryClient();
  const [route, navigate] = useRoute();
  const [notice, setNotice] = useState<string>();
  const notify = useCallback((text: string) => setNotice(text), []);
  const realtime = useRealtime(user.id, notify);
  const chats = useQuery({ queryKey: ['chats'], queryFn: api.chats });
  const [creating, setCreating] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [membersWidth, setMembersWidth] = useStoredNumber(
    'chat.membersWidth',
    MEMBERS_WIDTH.default,
  );

  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => forgetAccount(qc),
  });

  /** Opens a room or a DM. */
  const goToChat = useCallback((chatId: string) => navigate({ page: 'chat', chatId }), [navigate]);
  const openChat =
    route.page === 'chat' ? chats.data?.find((c) => c.id === route.chatId) : undefined;

  // Home → first room. A room we're no longer in (left, banned, bad link) → home.
  // Wait for a settled list, so a room joined a moment ago isn't bounced.
  useEffect(() => {
    if (!chats.data || chats.isFetching) return;
    if (route.page === 'home' && chats.data[0]) {
      navigate({ page: 'chat', chatId: chats.data[0].id }, true);
    } else if (route.page === 'chat' && !openChat) {
      navigate({ page: 'home' }, true);
    }
  }, [route, chats.data, chats.isFetching, openChat, navigate]);

  // Tab title shows the total unread, e.g. "(5) Chat".
  const totalUnread = (chats.data ?? []).reduce((n, c) => n + c.unread, 0);
  useEffect(() => {
    document.title = totalUnread > 0 ? `(${formatUnread(totalUnread)}) Chat` : 'Chat';
  }, [totalUnread]);

  // Narrow screens: close the drawers whenever the page changes.
  useEffect(() => {
    setSidebarOpen(false);
    setMembersOpen(false);
  }, [route]);

  const layoutClass = [
    'layout',
    openChat?.kind === 'room' ? '' : 'no-members',
    sidebarOpen ? 'sidebar-open' : '',
    membersOpen ? 'members-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="app">
      <TopBar
        user={user}
        route={route}
        realtime={realtime}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        onSignOut={() => logout.mutate()}
        signingOut={logout.isPending}
        onChangePassword={() => setChangingPassword(true)}
        onDeleteAccount={() => setDeletingAccount(true)}
      />
      <div className={layoutClass} style={{ '--members-w': `${membersWidth}px` } as CSSProperties}>
        <Sidebar
          chats={chats.data ?? []}
          openChat={openChat}
          onOpenRoom={goToChat}
          onNewRoom={() => setCreating(true)}
          onBrowse={() => navigate({ page: 'rooms' })}
          onContacts={() => navigate({ page: 'contacts' })}
        />

        <main className="center">
          {notice && (
            <div role="status" className="notice">
              <span>{notice}</span>
              <button onClick={() => setNotice(undefined)} aria-label="Dismiss">
                ✕
              </button>
            </div>
          )}
          {chats.isError && <p className="error page">Could not load your rooms.</p>}

          {route.page === 'chat' && openChat && (
            <ChatView
              key={openChat.id}
              chat={openChat}
              myUserId={user.id}
              actions={
                openChat.kind === 'room' && (
                  <>
                    <RoomActions chat={openChat} myUserId={user.id} />
                    <button
                      className="members-toggle"
                      onClick={() => setMembersOpen(!membersOpen)}
                      aria-pressed={membersOpen}
                    >
                      Members
                    </button>
                  </>
                )
              }
            />
          )}
          {route.page === 'rooms' && (
            <CatalogPage onOpenRoom={goToChat} onNewRoom={() => setCreating(true)} />
          )}
          {route.page === 'contacts' && <ContactsPage onOpenChat={goToChat} />}
          {route.page === 'sessions' && <SessionsPage onSignedOut={() => forgetAccount(qc)} />}
          {route.page === 'home' && chats.data?.length === 0 && (
            <div className="empty">
              <h2>Welcome, {user.username}</h2>
              <p className="muted">You’re not in any rooms yet.</p>
              <div className="actions">
                <button className="primary" onClick={() => navigate({ page: 'rooms' })}>
                  Browse public rooms
                </button>
                <button onClick={() => setCreating(true)}>Create a room</button>
              </div>
            </div>
          )}
        </main>

        {openChat?.kind === 'room' && (
          <MembersPanel
            chatId={openChat.id}
            myUserId={user.id}
            width={membersWidth}
            onWidthChange={setMembersWidth}
          />
        )}
      </div>

      {changingPassword && <ChangePasswordModal onClose={() => setChangingPassword(false)} />}
      {deletingAccount && (
        <DeleteAccountModal
          user={user}
          chats={chats.data ?? []}
          onClose={() => setDeletingAccount(false)}
        />
      )}
      {creating && (
        <CreateRoomModal
          onClose={() => setCreating(false)}
          onCreated={(chatId) => {
            setCreating(false);
            goToChat(chatId);
          }}
        />
      )}
    </div>
  );
}

/** A number kept in localStorage, e.g. a panel width. Falls back when storage is unavailable. */
function useStoredNumber(key: string, fallback: number): [number, (n: number) => void] {
  const [value, setValue] = useState(() => {
    try {
      const n = Number(localStorage.getItem(key));
      return Number.isFinite(n) && n > 0 ? n : fallback;
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (n: number) => {
      setValue(n);
      try {
        localStorage.setItem(key, String(n));
      } catch {
        // Private mode or storage disabled: keep it for this tab only.
      }
    },
    [key],
  );
  return [value, set];
}

function AuthForm({ notice }: { notice?: string }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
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

  if (mode === 'forgot') {
    return <ForgotPasswordForm initialEmail={email} onBack={() => setMode('login')} />;
  }

  return (
    <form className="auth" onSubmit={onSubmit}>
      <h1 style={{ marginTop: 0 }}>Chat</h1>
      {notice && mode === 'login' && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <h2 style={{ fontSize: 16 }}>{mode === 'login' ? 'Sign in' : 'Register'}</h2>
      <input
        type="email"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      {mode === 'register' && (
        <input
          placeholder="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
        />
      )}
      <input
        type="password"
        placeholder="Password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        required
      />
      <label style={{ display: 'block', marginBottom: 12 }}>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />{' '}
        Keep me signed in
      </label>
      {submit.error && <p className="error">{submit.error.message}</p>}
      <button type="submit" className="primary" disabled={submit.isPending}>
        {mode === 'login' ? 'Sign in' : 'Register'}
      </button>{' '}
      <button
        type="button"
        className="link"
        onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
      >
        {mode === 'login' ? 'Need an account?' : 'Have an account?'}
      </button>
      {mode === 'login' && (
        <div style={{ marginTop: 8 }}>
          <button type="button" className="link" onClick={() => setMode('forgot')}>
            Forgot password?
          </button>
        </div>
      )}
    </form>
  );
}

/** Asks for a reset e-mail. The answer is the same whether or not the account exists. */
function ForgotPasswordForm({
  initialEmail,
  onBack,
}: {
  initialEmail: string;
  onBack: () => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const send = useMutation({ mutationFn: () => api.forgotPassword(email) });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };

  return (
    <form className="auth" onSubmit={onSubmit}>
      <h1 style={{ marginTop: 0 }}>Chat</h1>
      <h2 style={{ fontSize: 16 }}>Reset password</h2>
      {send.isSuccess ? (
        <p role="status">
          If an account exists for <strong>{email}</strong>, we’ve sent it a link to choose a new
          password. The link works once, for an hour.
        </p>
      ) : (
        <>
          <p className="muted">We’ll e-mail you a link to choose a new password.</p>
          <input
            type="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus
          />
          {send.error && <p className="error">{send.error.message}</p>}
          <button type="submit" className="primary" disabled={send.isPending}>
            Send link
          </button>{' '}
        </>
      )}
      <button type="button" className="link" onClick={onBack}>
        Back to sign in
      </button>
    </form>
  );
}
