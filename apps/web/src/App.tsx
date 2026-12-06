import type { PublicUser } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api } from './api';
import { CatalogPage } from './CatalogPage';
import { ChatView } from './ChatView';
import { ContactsPage } from './ContactsPage';
import { CreateRoomModal } from './CreateRoomModal';
import { DeleteAccountModal } from './DeleteAccountModal';
import { MEMBERS_WIDTH, MembersPanel } from './MembersPanel';
import { RoomActions } from './RoomActions';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { useRoute } from './route';
import { formatUnread } from './unread';
import { useRealtime } from './useRealtime';

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  if (me.isPending) return <p style={{ padding: 24 }}>Loading…</p>;
  return me.data ? <SignedIn user={me.data} /> : <AuthForm />;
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
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [membersWidth, setMembersWidth] = useStoredNumber(
    'chat.membersWidth',
    MEMBERS_WIDTH.default,
  );

  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      // Nothing of this user's may outlive the session in memory.
      qc.clear();
      qc.setQueryData(['me'], null);
      document.title = 'Chat';
      window.history.replaceState(null, '', '#/');
    },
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
          {route.page === 'sessions' && (
            <Placeholder title="Sessions">
              The list of signed-in browsers, with revoke, arrives in step 15.
            </Placeholder>
          )}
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

function Placeholder({ title, children }: { title: string; children: string }) {
  return (
    <div className="page">
      <h1 style={{ fontSize: 20, margin: '0 0 12px' }}>{title}</h1>
      <p className="muted">{children}</p>
    </div>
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

  return (
    <form className="auth" onSubmit={onSubmit}>
      <h1 style={{ marginTop: 0 }}>Chat</h1>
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
    </form>
  );
}
