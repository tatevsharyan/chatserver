import { MESSAGE_MAX_BYTES, utf8Length, type ChatSummary, type Message } from '@chat/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { api } from './api';
import { addMessage, flatten, messagesKey } from './messages';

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

  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [unseen, setUnseen] = useState(false);
  // Remembered just before an older page is requested, to keep the view still.
  const beforePrepend = useRef<{ height: number; top: number } | null>(null);
  const firstId = list[0]?.id;
  const last = list.at(-1);

  const scrollToBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseen(false);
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
  }, [last?.id]); // only when the newest message changes

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX;
    if (atBottom.current) setUnseen(false);
    if (el.scrollTop < TOP_LOAD_PX && history.hasNextPage && !history.isFetchingNextPage) {
      beforePrepend.current = { height: el.scrollHeight, top: el.scrollTop };
      void history.fetchNextPage();
    }
  };

  return (
    <section style={styles.chat}>
      <header style={styles.header}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>#{chat.name}</strong> <span style={styles.muted}>{chat.description}</span>
        </div>
        {actions}
      </header>

      <div ref={scroller} onScroll={onScroll} style={styles.scroller}>
        {history.isFetchingNextPage && <p style={styles.muted}>Loading older messages…</p>}
        {history.data && !history.hasNextPage && list.length > 0 && (
          <p style={styles.muted}>Start of #{chat.name}</p>
        )}
        {history.isPending && <p style={styles.muted}>Loading…</p>}
        {history.isError && <p style={styles.error}>Could not load messages.</p>}
        {history.data && list.length === 0 && <p style={styles.muted}>No messages yet.</p>}
        {list.map((m) => (
          <MessageRow key={m.id} message={m} />
        ))}
      </div>

      {unseen && (
        <button style={styles.pill} onClick={scrollToBottom}>
          New messages ↓
        </button>
      )}

      <Composer chatId={chat.id} />
    </section>
  );
}

function MessageRow({ message }: { message: Message }) {
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <div style={styles.message}>
      <span style={styles.muted}>{time}</span>{' '}
      <strong>{message.author?.username ?? 'deleted user'}</strong>
      <div style={styles.body}>{message.body}</div>
    </div>
  );
}

function Composer({ chatId }: { chatId: string }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const bytes = utf8Length(text);
  const tooLong = bytes > MESSAGE_MAX_BYTES;
  const blank = text.trim().length === 0;

  const send = useMutation({
    mutationFn: (body: string) => api.send(chatId, body),
    onSuccess: (message) => {
      addMessage(qc, message);
      setText('');
    },
  });

  const submit = () => {
    if (!blank && !tooLong && !send.isPending) send.mutate(text);
  };

  // Enter sends, Shift+Enter adds a line. Don't send mid-IME composition.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div style={styles.composer}>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Message (Enter to send, Shift+Enter for a new line)"
        rows={3}
        style={styles.textarea}
      />
      <div style={styles.composerBar}>
        <span style={tooLong ? styles.error : styles.muted}>
          {bytes > MESSAGE_MAX_BYTES * 0.8 ? `${bytes} / ${MESSAGE_MAX_BYTES} bytes` : ''}
        </span>
        {send.isError && <span style={styles.error}>{send.error.message}</span>}
        <button onClick={submit} disabled={blank || tooLong || send.isPending}>
          Send
        </button>
      </div>
    </div>
  );
}

const styles = {
  chat: {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    height: '70vh',
    border: '1px solid #ccc',
    borderRadius: 6,
  },
  header: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    padding: '8px 12px',
    borderBottom: '1px solid #ddd',
  },
  scroller: { flex: 1, overflowY: 'auto', padding: '8px 12px' },
  message: { padding: '4px 0' },
  body: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  muted: { color: '#777', fontSize: 13 },
  error: { color: 'crimson', fontSize: 13 },
  pill: {
    position: 'absolute',
    bottom: 110,
    left: '50%',
    transform: 'translateX(-50%)',
    borderRadius: 16,
    padding: '4px 12px',
  },
  composer: { borderTop: '1px solid #ddd', padding: 8 },
  textarea: { width: '100%', boxSizing: 'border-box', resize: 'vertical', font: 'inherit' },
  composerBar: { display: 'flex', justifyContent: 'flex-end', gap: 8, alignItems: 'center' },
} satisfies Record<string, CSSProperties>;
