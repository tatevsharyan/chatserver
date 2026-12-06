import type { Message } from '@chat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api } from './api';
import { Attachments } from './Attachments';
import { removeMessage, replaceMessage } from './messages';

export interface MessagePermissions {
  /** I may post here (not a frozen DM, R5); edits and deletes need it too. */
  canPost: boolean;
  /** Room admin or owner: may delete anyone's message (§8). Never in a DM. */
  canModerate: boolean;
}

/**
 * One message: reply quote, text, files, "edited", and a toolbar (hover, or
 * tap on touch screens) with Reply / Edit / Delete. The buttons only mirror
 * the server's rules; it checks every action again.
 */
export function MessageRow({
  message,
  myUserId,
  perms,
  editing,
  onEdit,
  onReply,
  onJump,
}: {
  message: Message;
  myUserId: string;
  perms: MessagePermissions;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  onReply: () => void;
  onJump: (messageId: number) => void;
}) {
  const qc = useQueryClient();
  const mine = message.author?.id === myUserId;
  const canEdit = mine && perms.canPost;
  const canDelete = (mine && perms.canPost) || (!mine && perms.canModerate);
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  const remove = useMutation({
    mutationFn: () => api.deleteMessage(message.id),
    onSuccess: () => removeMessage(qc, message.chatId, message.id),
  });
  const onDelete = () => {
    const whose = mine ? 'your message' : `${message.author?.username ?? 'this'}'s message`;
    if (confirm(`Delete ${whose}? This can't be undone.`)) remove.mutate();
  };

  return (
    <div className="message" id={`msg-${message.id}`} tabIndex={-1}>
      {message.replyTo && <ReplyQuote quote={message.replyTo} onJump={onJump} />}
      <div className="message-head">
        <strong>{message.author?.username ?? 'deleted user'}</strong>{' '}
        <span className="muted">{time}</span>
        {message.editedAt && (
          <span className="muted edited" title={new Date(message.editedAt).toLocaleString()}>
            {' '}
            edited
          </span>
        )}
        {!editing && (perms.canPost || canDelete) && (
          <span className="msg-actions" role="toolbar" aria-label="Message actions">
            {perms.canPost && (
              <button className="link" onClick={onReply} title="Reply">
                ↩ Reply
              </button>
            )}
            {canEdit && (
              <button className="link" onClick={() => onEdit(true)} title="Edit">
                ✎ Edit
              </button>
            )}
            {canDelete && (
              <button className="link danger" onClick={onDelete} disabled={remove.isPending}>
                🗑 Delete
              </button>
            )}
          </span>
        )}
      </div>
      {editing ? (
        <EditBox
          message={message}
          onDone={() => onEdit(false)}
          onSaved={(m) => replaceMessage(qc, m)}
        />
      ) : (
        <>
          {message.body && <div className="body">{message.body}</div>}
          <Attachments files={message.attachments} />
        </>
      )}
      {remove.error && <div className="error">{remove.error.message}</div>}
    </div>
  );
}

function ReplyQuote({
  quote,
  onJump,
}: {
  quote: NonNullable<Message['replyTo']>;
  onJump: (id: number) => void;
}) {
  if (quote.deleted) {
    return (
      <div className="reply-quote deleted">
        ↩ <em>message deleted</em>
      </div>
    );
  }
  return (
    <button className="reply-quote" onClick={() => onJump(quote.id)} title="Show the original">
      ↩ <strong>@{quote.author?.username ?? 'deleted user'}</strong>{' '}
      <span className="reply-quote-text">{quote.preview}</span>
    </button>
  );
}

/** Inline editor: Enter saves, Shift+Enter adds a line, Esc cancels. */
function EditBox({
  message,
  onDone,
  onSaved,
}: {
  message: Message;
  onDone: () => void;
  onSaved: (m: Message) => void;
}) {
  const isFile = message.attachments.length > 0;
  const initial = isFile ? (message.attachments[0]!.comment ?? '') : message.body;
  const [text, setText] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const save = useMutation({
    mutationFn: () => api.editMessage(message.id, text),
    onSuccess: (m) => {
      onSaved(m);
      onDone();
    },
  });
  const submit = () => {
    if (text === initial) return onDone();
    if (!isFile && !text.trim()) return; // the server would refuse an empty text message
    save.mutate();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onDone();
    }
  };

  return (
    <div className="edit-box">
      {isFile && <Attachments files={message.attachments.map((a) => ({ ...a, comment: null }))} />}
      <textarea
        ref={box}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={Math.min(8, Math.max(2, text.split('\n').length))}
        placeholder={isFile ? 'Comment (optional)' : undefined}
        aria-label={isFile ? 'Edit comment' : 'Edit message'}
      />
      <div className="muted">
        Enter to save · Esc to cancel
        {save.error && <span className="error"> · {save.error.message}</span>}
      </div>
    </div>
  );
}
