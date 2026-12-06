import {
  MESSAGE_MAX_BYTES,
  SNIFF_BYTES,
  formatBytes,
  sizeLimit,
  sniffImage,
  utf8Length,
  type Message,
} from '@chat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { api } from './api';
import { addMessage } from './messages';

export interface ComposerHandle {
  /** Queue files (from drag & drop on the chat). */
  addFiles: (files: File[]) => void;
  /** Start replying to a message (the next message or file quotes it). */
  replyTo: (message: Message) => void;
}

interface Pending {
  key: number;
  file: File;
  isImage: boolean;
  /** Object URL for image thumbnails. */
  preview: string | null;
}

/** Checks a file against the same rule the server uses (sniffed bytes, §9 limits). */
async function inspect(file: File): Promise<{ isImage: boolean; problem: string | null }> {
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  const isImage = sniffImage(head) !== null;
  if (file.size === 0) return { isImage, problem: `${file.name} is empty` };
  if (file.size > sizeLimit(isImage)) {
    return {
      isImage,
      problem: `${file.name} is ${formatBytes(file.size)}: ${isImage ? 'images' : 'files'} can be at most ${formatBytes(sizeLimit(isImage))}`,
    };
  }
  return { isImage, problem: null };
}

/**
 * Text box plus files: 📎 button, paste and drag & drop all queue files here.
 * Each file is sent as its own message; the typed text becomes the first
 * file's comment (or a plain message when no file is queued).
 */
export const Composer = forwardRef<
  ComposerHandle,
  {
    chatId: string;
    /** ↑ in an empty composer: edit my last message. */
    onEditLast?: () => void;
  }
>(function Composer({ chatId, onEditLast }, ref) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [pending, setPending] = useState<Pending[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const nextKey = useRef(0);

  const bytes = utf8Length(text);
  const tooLong = bytes > MESSAGE_MAX_BYTES;
  const blank = text.trim().length === 0;

  // Free thumbnail URLs when files leave the queue or the chat closes.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(
    () => () => {
      for (const p of pendingRef.current) if (p.preview) URL.revokeObjectURL(p.preview);
    },
    [],
  );

  const addFiles = async (files: File[]) => {
    setProblem(null);
    const accepted: Pending[] = [];
    for (const file of files) {
      const { isImage, problem: why } = await inspect(file);
      if (why) {
        setProblem(why);
        continue;
      }
      accepted.push({
        key: nextKey.current++,
        file,
        isImage,
        preview: isImage ? URL.createObjectURL(file) : null,
      });
    }
    setPending((list) => [...list, ...accepted]);
  };
  useImperativeHandle(ref, () => ({
    addFiles: (files) => void addFiles(files),
    replyTo: (message) => {
      setReplyingTo(message);
      textarea.current?.focus();
    },
  }));

  const remove = (key: number) =>
    setPending((list) => {
      const gone = list.find((p) => p.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return list.filter((p) => p.key !== key);
    });

  const send = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => {
      const replyToId = replyingTo?.id;
      if (pending.length === 0) return [await api.send(chatId, text, replyToId)];
      const sent = [];
      // One message per file, in order. Text goes with the first one.
      for (const [i, p] of pending.entries()) {
        setProgress(0);
        sent.push(
          await api.sendFile(
            chatId,
            p.file,
            i === 0 ? text : '',
            i === 0 ? replyToId : undefined,
            setProgress,
          ),
        );
        remove(p.key);
        // The comment went with the first file; a retry after a later failure
        // must not attach it again.
        if (i === 0) {
          setText('');
          setReplyingTo(null);
        }
      }
      return sent;
    },
    onSuccess: (messages) => {
      for (const m of messages) addMessage(qc, m);
      setText('');
      setReplyingTo(null);
    },
    onSettled: () => setProgress(null),
  });

  const canSend = !send.isPending && !tooLong && (pending.length > 0 || !blank);
  const submit = () => {
    if (canSend) send.mutate();
  };

  // Enter sends, Shift+Enter adds a line. Don't send mid-IME composition.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && replyingTo) {
      setReplyingTo(null);
    } else if (e.key === 'ArrowUp' && text === '' && pending.length === 0 && onEditLast) {
      e.preventDefault();
      onEditLast();
    }
  };

  // Pasted files (e.g. a screenshot) go through the same path as the 📎 button.
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return; // plain text paste
    e.preventDefault();
    void addFiles(files);
  };

  return (
    <div className="composer">
      {replyingTo && (
        <div className="reply-bar">
          <span className="muted">Replying to</span>{' '}
          <strong>@{replyingTo.author?.username ?? 'deleted user'}</strong>{' '}
          <span className="reply-bar-preview">{previewOf(replyingTo)}</span>
          <button
            className="link"
            onClick={() => setReplyingTo(null)}
            aria-label="Cancel reply"
            title="Cancel (Esc)"
          >
            ✕
          </button>
        </div>
      )}
      {pending.length > 0 && (
        <ul className="pending-files plain-list">
          {pending.map((p) => (
            <li key={p.key} className="pending-file">
              {p.preview ? (
                <img src={p.preview} alt="" className="pending-thumb" />
              ) : (
                <span aria-hidden>📄</span>
              )}
              <span className="attachment-name">{p.file.name}</span>
              <span className="muted">{formatBytes(p.file.size)}</span>
              <button
                className="link"
                onClick={() => remove(p.key)}
                disabled={send.isPending}
                aria-label={`Remove ${p.file.name}`}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {progress !== null && (
        <progress className="upload-progress" value={progress} max={1} aria-label="Uploading" />
      )}
      <textarea
        ref={textarea}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        placeholder={
          pending.length
            ? 'Add a comment (optional), Enter to send'
            : 'Message (Enter to send, Shift+Enter for a new line, paste or drop files)'
        }
        rows={3}
      />
      <div className="composer-bar">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []));
            e.target.value = ''; // allow picking the same file again
          }}
        />
        <button
          onClick={() => fileInput.current?.click()}
          disabled={send.isPending}
          title="Attach files (images up to 3 MB, other files up to 20 MB)"
          aria-label="Attach files"
        >
          📎
        </button>
        <span className={tooLong ? 'error' : 'muted'} style={{ marginRight: 'auto' }}>
          {bytes > MESSAGE_MAX_BYTES * 0.8 ? `${bytes} / ${MESSAGE_MAX_BYTES} bytes` : ''}
        </span>
        {problem && <span className="error">{problem}</span>}
        {send.isError && <span className="error">{send.error.message}</span>}
        <button className="primary" onClick={submit} disabled={!canSend}>
          {pending.length > 1 ? `Send ${pending.length} files` : 'Send'}
        </button>
      </div>
    </div>
  );
});

/** One line of the message being replied to. */
function previewOf(m: Message): string {
  const file = m.attachments[0];
  return m.body || file?.comment || (file ? `📎 ${file.name}` : '');
}
