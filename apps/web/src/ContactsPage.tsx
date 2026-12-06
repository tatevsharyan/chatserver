import { FRIEND_REQUEST_TEXT_MAX, type FriendsResponse } from '@chat/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { api } from './api';
import { LoadError } from './LoadError';
import { useOpenDm } from './dm';
import { PRESENCE_COLORS } from './MembersPanel';

/** Friends, requests both ways and blocked users (DESIGN.md §2.3, R4, R5). */
export function ContactsPage({ onOpenChat }: { onOpenChat: (chatId: string) => void }) {
  const qc = useQueryClient();
  const contacts = useQuery({ queryKey: ['friends'], queryFn: api.friends });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['friends'] });
    void qc.invalidateQueries({ queryKey: ['chats'] });
  };
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: refresh,
  });
  const openDm = useOpenDm(onOpenChat);
  const data: FriendsResponse | undefined = contacts.data;

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <h1 style={{ fontSize: 20, margin: '0 0 12px' }}>Contacts</h1>
      <AddFriend onSent={refresh} />
      {contacts.isError && !contacts.data && (
        <LoadError what="contacts" onRetry={() => void contacts.refetch()} />
      )}

      {data && data.incoming.length > 0 && (
        <Block title="Friend requests">
          {data.incoming.map((r) => (
            <Row
              key={r.id}
              name={r.user.username}
              detail={r.text ? `“${r.text}”` : undefined}
              actions={
                <>
                  <button
                    className="primary"
                    onClick={() => act.mutate(() => api.acceptFriendRequest(r.id))}
                  >
                    Accept
                  </button>
                  <button onClick={() => act.mutate(() => api.declineFriendRequest(r.id))}>
                    Decline
                  </button>
                </>
              }
            />
          ))}
        </Block>
      )}

      <Block title={`Friends${data ? ` · ${data.friends.length}` : ''}`}>
        {data?.friends.length === 0 && (
          <p className="muted">
            No friends yet. Add someone by username above, or use “+ Friend” in a room’s member
            list.
          </p>
        )}
        {data?.friends.map((f) => (
          <Row
            key={f.user.id}
            name={f.user.username}
            dot={PRESENCE_COLORS[f.status]}
            detail={f.status === 'online' ? undefined : f.status === 'afk' ? 'AFK' : 'offline'}
            actions={
              <>
                <button
                  className="primary"
                  disabled={openDm.isPending}
                  onClick={() => (f.dmChatId ? onOpenChat(f.dmChatId) : openDm.mutate(f.user.id))}
                >
                  Message
                </button>
                <button
                  onClick={() => {
                    if (confirm(`Remove ${f.user.username} from your friends?`)) {
                      act.mutate(() => api.removeFriend(f.user.id));
                    }
                  }}
                >
                  Remove
                </button>
                <button
                  onClick={() => {
                    if (
                      confirm(
                        `Block ${f.user.username}? This ends the friendship; your messages stay visible but nobody can write in them.`,
                      )
                    ) {
                      act.mutate(() => api.block(f.user.id));
                    }
                  }}
                >
                  Block
                </button>
              </>
            }
          />
        ))}
      </Block>

      {data && data.outgoing.length > 0 && (
        <Block title="Sent requests">
          {data.outgoing.map((r) => (
            <Row
              key={r.id}
              name={r.user.username}
              detail="waiting for an answer"
              actions={
                <button onClick={() => act.mutate(() => api.cancelFriendRequest(r.id))}>
                  Cancel
                </button>
              }
            />
          ))}
        </Block>
      )}

      {data && data.blocked.length > 0 && (
        <Block title="Blocked">
          {data.blocked.map((u) => (
            <Row
              key={u.id}
              name={u.username}
              detail="unblocking doesn't make you friends again"
              actions={<button onClick={() => act.mutate(() => api.unblock(u.id))}>Unblock</button>}
            />
          ))}
        </Block>
      )}
    </div>
  );
}

function AddFriend({ onSent }: { onSent: () => void }) {
  const [username, setUsername] = useState('');
  const [text, setText] = useState('');
  const send = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api.sendFriendRequest(username.trim(), text),
    onSuccess: () => {
      setUsername('');
      setText('');
      onSent();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (username.trim()) send.mutate();
  };

  return (
    <form onSubmit={submit} style={styles.add}>
      <input
        placeholder="username"
        aria-label="Username"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        required
      />
      <input
        placeholder="message (optional)"
        aria-label="Message"
        value={text}
        maxLength={FRIEND_REQUEST_TEXT_MAX}
        onChange={(e) => setText(e.target.value)}
        style={{ flex: 1, minWidth: 140 }}
      />
      <button type="submit" className="primary" disabled={send.isPending}>
        Add friend
      </button>
      {send.data && (
        <span className="muted">
          {send.data === 'accepted' ? 'You are now friends ✓' : 'Request sent ✓'}
        </span>
      )}
      {send.error && <span className="error">{send.error.message}</span>}
    </form>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ marginTop: 20 }}>
      <h2 style={styles.h2}>{title}</h2>
      {children}
    </section>
  );
}

function Row({
  name,
  dot,
  detail,
  actions,
}: {
  name: string;
  dot?: string;
  detail?: string;
  actions: ReactNode;
}) {
  return (
    <div className="catalog-item">
      <div className="info">
        {dot && <span className="dot" style={{ background: dot, marginRight: 6 }} />}
        <strong>{name}</strong> {detail && <span className="muted">{detail}</span>}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>{actions}</div>
    </div>
  );
}

const styles = {
  add: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  h2: {
    fontSize: 13,
    color: 'var(--muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    margin: '0 0 4px',
  },
} satisfies Record<string, CSSProperties>;
