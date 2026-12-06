import type { ChatSummary } from '@chat/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { PRESENCE_COLORS } from './MembersPanel';
import { Composer, type ComposerHandle } from './Composer';
import { MessageRow, type MessagePermissions } from './MessageRow';
import { flatten, messagesKey } from './messages';
import { clearUnread, isReading, setViewing } from './unread';

/** Wait this long before telling the server, so fast scrolling sends one request. */
const MARK_READ_DEBOUNCE_MS = 500;

/** "At the bottom" if within this many px of it. */
const BOTTOM_SLACK_PX = 40;
/** Start loading the previous page this close to the top. */
const TOP_LOAD_PX = 150;

export function ChatView({
  chat,
  myUserId,
  actions,
}: {
  chat: ChatSummary;
  myUserId: string;
  /** Shown at the right of the header. */
  actions?: ReactNode;
}) {
  const history = useInfiniteQuery({
    queryKey: messagesKey(chat.id),
    queryFn: ({ pageParam }) => api.history(chat.id, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.hasMore ? last.messages.at(-1)?.id : undefined),
    // Realtime events keep it fresh; refetch only on reconnect (see App).
    staleTime: Infinity,
  });
  const list = flatten(history.data);
  const composer = useRef<ComposerHandle>(null);
  const [dragging, setDragging] = useState(false);
  const canPost = !chat.dm || chat.dm.canPost;
  const perms: MessagePermissions = {
    canPost,
    canModerate: chat.kind === 'room' && chat.role !== 'member',
  };
  const [editingId, setEditingId] = useState<number | null>(null);

  /** Scrolls to a message (e.g. a reply's original) and flashes it, if it's loaded. */
  const jumpTo = (messageId: number) => {
    const el = document.getElementById(`msg-${messageId}`);
    if (!el) return; // older than what's loaded: the quote's text has to do
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth; // restart the animation
    el.classList.add('flash');
  };

  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [unseen, setUnseen] = useState(false);
  // Remembered just before an older page is requested, to keep the view still.
  const beforePrepend = useRef<{ height: number; top: number } | null>(null);
  const firstId = list[0]?.id;
  const last = list.at(-1);

  // ---- read marker (unread badges) ----
  const qc = useQueryClient();
  // Where the "New" divider goes: my marker when the chat was opened, if
  // anything was unread then. It stays put until I leave the chat.
  const [dividerAfter] = useState(() => (chat.unread > 0 ? (chat.lastReadMessageId ?? 0) : null));
  const firstUnreadId =
    dividerAfter === null
      ? undefined
      : list.find((m) => m.id > dividerAfter && m.author?.id !== myUserId)?.id;
  const newestId = useRef<number | undefined>(undefined);
  newestId.current = last?.id;
  const markedUpTo = useRef(chat.lastReadMessageId ?? 0);
  const pending = useRef<{ id: number; timer: ReturnType<typeof setTimeout> } | null>(null);

  const sendRead = useCallback(
    (id: number) => {
      markedUpTo.current = Math.max(markedUpTo.current, id);
      void api.markRead(chat.id, id).catch(() => {
        // Not fatal: the badge comes back on the next chat list refresh.
      });
    },
    [chat.id],
  );

  /** Read = chat open, tab visible, scrolled to the bottom. Then tell the server (debounced). */
  const maybeMarkRead = useCallback(() => {
    setViewing({ chatId: chat.id, atBottom: atBottom.current });
    const id = newestId.current;
    if (!id || id <= markedUpTo.current || !isReading(chat.id)) return;
    clearUnread(qc, chat.id);
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = {
      id,
      timer: setTimeout(() => {
        pending.current = null;
        sendRead(id);
      }, MARK_READ_DEBOUNCE_MS),
    };
  }, [chat.id, qc, sendRead]);

  useEffect(() => {
    maybeMarkRead(); // register as the viewed chat right away, even while empty
    const onVisibility = () => maybeMarkRead();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      setViewing(null);
      // Leaving within the debounce window: don't lose the read.
      if (pending.current) {
        clearTimeout(pending.current.timer);
        sendRead(pending.current.id);
        pending.current = null;
      }
    };
  }, [maybeMarkRead, sendRead]);

  const scrollToBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseen(false);
    maybeMarkRead();
  };

  // Older page prepended: keep the same messages under the user's eyes.
  useLayoutEffect(() => {
    const el = scroller.current;
    const saved = beforePrepend.current;
    if (!el || !saved) return;
    el.scrollTop = el.scrollHeight - saved.height + saved.top;
    beforePrepend.current = null;
  }, [firstId]);

  // New message at the end: follow it only if the user is at the bottom or
  // sent it; otherwise show a pill (R12: no forced autoscroll).
  useLayoutEffect(() => {
    if (!last) return;
    if (atBottom.current || last.author?.id === myUserId) scrollToBottom();
    else setUnseen(true);
    maybeMarkRead();
  }, [last?.id]); // only when the newest message changes

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX;
    if (atBottom.current) setUnseen(false);
    maybeMarkRead();
    if (el.scrollTop < TOP_LOAD_PX && history.hasNextPage && !history.isFetchingNextPage) {
      beforePrepend.current = { height: el.scrollHeight, top: el.scrollTop };
      void history.fetchNextPage();
    }
  };

  return (
    <section
      className={`chat${dragging ? ' dragging' : ''}`}
      // Drop files anywhere on the chat: same path as 📎 and paste.
      onDragOver={(e) => {
        if (!canPost || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!canPost) return;
        e.preventDefault();
        setDragging(false);
        composer.current?.addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="chat-header">
        <div className="chat-title" title={chat.description ?? undefined}>
          {chat.dm ? (
            <DmTitle chat={chat} />
          ) : (
            <>
              <strong>
                {chat.visibility === 'private' ? '🔒 ' : '#'}
                {chat.name}
              </strong>{' '}
              {chat.description && <span className="muted">{chat.description}</span>}
            </>
          )}
        </div>
        <div className="chat-actions">{actions}</div>
      </header>

      <div ref={scroller} onScroll={onScroll} className="scroller">
        {history.isFetchingNextPage && <p className="muted">Loading older messages…</p>}
        {history.data && !history.hasNextPage && list.length > 0 && (
          <p className="muted">Start of {chatLabel(chat)}</p>
        )}
        {history.isPending && <p className="muted">Loading…</p>}
        {history.isError && <p className="error">Could not load messages.</p>}
        {history.data && list.length === 0 && <p className="muted">No messages yet. Say hello!</p>}
        {list.map((m) => (
          <div key={m.id}>
            {m.id === firstUnreadId && (
              <div className="new-divider" role="separator">
                <span>New</span>
              </div>
            )}
            <MessageRow
              message={m}
              myUserId={myUserId}
              perms={perms}
              editing={editingId === m.id}
              onEdit={(on) => setEditingId(on ? m.id : null)}
              onReply={() => composer.current?.replyTo(m)}
              onJump={jumpTo}
            />
          </div>
        ))}
      </div>

      {unseen && (
        <button className="pill" onClick={scrollToBottom}>
          New messages ↓
        </button>
      )}

      {!canPost ? (
        <p className="composer muted" role="status">
          You can’t message {chatLabel(chat)}: you’re no longer friends, or one of you blocked the
          other. The history stays visible.
        </p>
      ) : (
        <Composer
          ref={composer}
          chatId={chat.id}
          onEditLast={() => {
            const last = [...list].reverse().find((m) => m.author?.id === myUserId);
            if (last) setEditingId(last.id);
          }}
        />
      )}
    </section>
  );
}

function chatLabel(chat: ChatSummary): string {
  return chat.dm ? `@${chat.dm.peer?.username ?? 'deleted user'}` : `#${chat.name}`;
}

/** DM header: @peer with their presence while they're a friend. */
function DmTitle({ chat }: { chat: ChatSummary }) {
  const contacts = useQuery({ queryKey: ['friends'], queryFn: api.friends });
  const peerId = chat.dm?.peer?.id;
  const friend = contacts.data?.friends.find((f) => f.user.id === peerId);
  return (
    <>
      {friend && (
        <span
          className="dot"
          style={{ background: PRESENCE_COLORS[friend.status], marginRight: 6 }}
          title={friend.status}
        />
      )}
      <strong>{chatLabel(chat)}</strong>{' '}
      {friend?.status === 'afk' && <span className="muted">AFK</span>}
      {!chat.dm?.canPost && <span className="muted">read-only</span>}
    </>
  );
}
