import type { ChatSummary } from '@chat/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { LoadError } from './LoadError';
import { PRESENCE_COLORS } from './MembersPanel';
import { Composer, type ComposerHandle } from './Composer';
import { MessageRow, type MessagePermissions } from './MessageRow';
import { flatten, messagesKey, type MessagesData } from './messages';
import { firstUnreadId as findFirstUnread, isAtBottom, onArrival, pillLabel } from './scroll';
import { toast } from './toast';
import { clearUnread, isReading, setViewing } from './unread';

/** Wait this long before telling the server, so fast scrolling sends one request. */
const MARK_READ_DEBOUNCE_MS = 500;

/** Start loading the previous page this close to the top. */
const TOP_LOAD_PX = 150;
/** "Jump to original" loads at most this many older pages looking for it. */
const JUMP_MAX_PAGES = 10;

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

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

  const qc = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  /** New messages from others that arrived while scrolled up (the pill). */
  const [unseen, setUnseen] = useState(0);
  /** Newest message id already handled; null until the first positioning. */
  const seenNewest = useRef<number | null>(null);
  // Remembered just before an older page is requested, to keep the view still.
  const beforePrepend = useRef<{ height: number; top: number; firstId: number } | null>(null);
  const loadingOlder = useRef(false);
  const firstId = list[0]?.id;
  const last = list.at(-1);

  // ---- read marker (unread badges) ----
  // Where the "New" divider goes: my marker when the chat was opened, if
  // anything was unread then. It stays put until I leave the chat.
  const [dividerAfter] = useState(() => (chat.unread > 0 ? (chat.lastReadMessageId ?? 0) : null));
  const firstUnreadId = findFirstUnread(list, dividerAfter, myUserId, history.hasNextPage);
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

  // ---- scrolling (R12) ----
  const updateAtBottom = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = isAtBottom(el);
    if (atBottom.current) setUnseen(0);
  };

  const scrollToBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseen(0);
    maybeMarkRead();
  };

  /** Loads the previous page, keeping the view still. Resolves when it has arrived. */
  const loadOlder = async () => {
    const data = qc.getQueryData<MessagesData>(messagesKey(chat.id));
    const oldest = flatten(data)[0];
    if (loadingOlder.current || !oldest || !data?.pages.at(-1)?.hasMore) return;
    const el = scroller.current;
    if (el)
      beforePrepend.current = { height: el.scrollHeight, top: el.scrollTop, firstId: oldest.id };
    loadingOlder.current = true;
    try {
      await history.fetchNextPage();
    } finally {
      loadingOlder.current = false;
    }
  };

  // Older page prepended: keep the same messages under the user's eyes.
  useLayoutEffect(() => {
    const el = scroller.current;
    const saved = beforePrepend.current;
    if (!el || !saved || firstId === undefined || firstId >= saved.firstId) return;
    el.scrollTop = el.scrollHeight - saved.height + saved.top;
    beforePrepend.current = null;
  }, [firstId]);

  // The newest message changed. The first time, position the view: at the
  // "New" divider if something is unread, else at the bottom. After that,
  // follow new messages only from the bottom or my own; otherwise count them
  // on the pill (R12: no forced autoscroll). Edits and deletes don't count.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !last) return;
    if (seenNewest.current === null) {
      seenNewest.current = last.id;
      const divider = el.querySelector('.new-divider');
      if (divider) {
        el.scrollTop += divider.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
      } else if (dividerAfter !== null && history.hasNextPage) {
        // Unread starts above the loaded page: start at its top and fetch more.
        el.scrollTop = 0;
        void loadOlder();
      } else {
        el.scrollTop = el.scrollHeight;
      }
      updateAtBottom();
      maybeMarkRead();
      return;
    }
    const arrival = onArrival(list, seenNewest.current, atBottom.current, myUserId);
    seenNewest.current = Math.max(seenNewest.current, last.id);
    if (arrival.kind === 'follow') scrollToBottom();
    else if (arrival.kind === 'pill') setUnseen((n) => n + arrival.count);
    maybeMarkRead();
  }, [last?.id]); // only when the newest message changes

  // At the bottom, stay there when things change size: images loading, the
  // composer growing, a phone keyboard opening.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current && seenNewest.current !== null) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  // A first page shorter than the screen can't be scrolled to load more: fill it.
  useEffect(() => {
    const el = scroller.current;
    if (el && history.data && el.scrollHeight <= el.clientHeight + TOP_LOAD_PX) void loadOlder();
  }, [history.data]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    updateAtBottom();
    maybeMarkRead();
    if (el.scrollTop < TOP_LOAD_PX) void loadOlder();
  };

  /**
   * Scrolls to a message (a reply's original) and flashes it. Loads older
   * pages to find it, up to JUMP_MAX_PAGES.
   */
  const jumpTo = async (messageId: number) => {
    for (let pages = 0; ; pages++) {
      const el = document.getElementById(`msg-${messageId}`);
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.remove('flash');
        void el.offsetWidth; // restart the animation
        el.classList.add('flash');
        return;
      }
      const data = qc.getQueryData<MessagesData>(messagesKey(chat.id));
      const oldest = flatten(data)[0];
      // Newer than the oldest loaded but not shown: deleted, and the quote says so.
      if (!oldest || messageId > oldest.id) return;
      if (pages >= JUMP_MAX_PAGES || !data?.pages.at(-1)?.hasMore) {
        toast.info('The original message is too far back to show here.');
        return;
      }
      await loadOlder();
      await nextFrame();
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
        <div ref={content}>
          {history.isFetchingNextPage && <p className="muted">Loading older messages…</p>}
          {history.data && !history.hasNextPage && list.length > 0 && (
            <p className="muted">Start of {chatLabel(chat)}</p>
          )}
          {history.isPending && <p className="muted">Loading…</p>}
          {history.isError && !history.data && (
            <LoadError what="messages" onRetry={() => void history.refetch()} />
          )}
          {history.data && list.length === 0 && <EmptyChat chat={chat} canPost={canPost} />}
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
                onJump={(id) => void jumpTo(id)}
              />
            </div>
          ))}
        </div>
      </div>

      {unseen > 0 && (
        <button className="pill" onClick={scrollToBottom}>
          {pillLabel(unseen)}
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

function EmptyChat({ chat, canPost }: { chat: ChatSummary; canPost: boolean }) {
  return (
    <div className="empty-chat muted">
      {chat.dm
        ? canPost
          ? `This is the start of your conversation with ${chatLabel(chat)}.`
          : 'No messages.'
        : `No messages in ${chatLabel(chat)} yet.`}
      {canPost && <div>Say hello! You can also paste or drop files here.</div>}
    </div>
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
