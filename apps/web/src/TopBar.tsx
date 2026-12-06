import type { PublicUser } from '@chat/shared';
import { useEffect, useRef, useState } from 'react';
import { routeHref, type Route } from './route';
import type { RealtimeStatus } from './ws';

const LINKS: { label: string; route: Route }[] = [
  { label: 'Public rooms', route: { page: 'rooms' } },
  { label: 'Contacts', route: { page: 'contacts' } },
  { label: 'Sessions', route: { page: 'sessions' } },
];

const CONNECTION: Record<RealtimeStatus, { color: string; label: string }> = {
  open: { color: 'var(--ok)', label: 'connected' },
  connecting: { color: '#e0a100', label: 'connecting…' },
  closed: { color: 'var(--danger)', label: 'offline, retrying' },
};

export function TopBar({
  user,
  route,
  realtime,
  onToggleSidebar,
  onSignOut,
  signingOut,
  onChangePassword,
  onDeleteAccount,
}: {
  user: PublicUser;
  route: Route;
  realtime: RealtimeStatus;
  onToggleSidebar: () => void;
  onSignOut: () => void;
  signingOut: boolean;
  onChangePassword: () => void;
  onDeleteAccount: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close the profile menu on any click outside it.
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  const conn = CONNECTION[realtime];
  return (
    <header className="topbar">
      <button className="menu-toggle" onClick={onToggleSidebar} aria-label="Rooms and contacts">
        ☰
      </button>
      <a className="brand" href="#/" style={{ color: 'inherit', textDecoration: 'none' }}>
        Chat
      </a>
      <nav>
        {LINKS.map((l) => (
          <a
            key={l.label}
            href={routeHref(l.route)}
            className={route.page === l.route.page ? 'active' : undefined}
          >
            {l.label}
          </a>
        ))}
      </nav>
      <div className="profile" ref={menuRef}>
        <button
          onClick={() => setMenuOpen(!menuOpen)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={conn.label}
        >
          <span className="dot" style={{ background: conn.color }} /> {user.username} ▾
        </button>
        {menuOpen && (
          <div className="profile-menu" role="menu">
            <div>
              <strong>{user.username}</strong>
              <div className="muted">{user.email}</div>
              <div className="muted">
                <span className="dot" style={{ background: conn.color }} /> {conn.label}
              </div>
            </div>
            <button role="menuitem" onClick={onSignOut} disabled={signingOut}>
              Sign out
            </button>
            <button
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onChangePassword();
              }}
            >
              Change password…
            </button>
            <button
              role="menuitem"
              className="link danger"
              onClick={() => {
                setMenuOpen(false);
                onDeleteAccount();
              }}
            >
              Delete account…
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
