import { z } from 'zod';
import { Attachment } from './files.js';
import { MemberRole } from './rooms.js';

/** DESIGN.md §7: message text is at most 3 KB of UTF-8. */
export const MESSAGE_MAX_BYTES = 3072;
export const HISTORY_PAGE_DEFAULT = 50;
export const HISTORY_PAGE_MAX = 100;
/** The server stops counting unread messages here; the UI shows "99+". */
export const UNREAD_CAP = 100;
/** Characters of the original shown in a reply's quote. */
export const REPLY_PREVIEW_MAX = 140;

/**
 * UTF-8 byte length, same as Buffer.byteLength(s, 'utf8') and TextEncoder.
 * Written out so the shared package needs neither DOM nor Node types.
 */
export function utf8Length(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4; // surrogate pair = one code point above U+FFFF (most emoji)
      i++;
    } else bytes += 3; // rest of the BMP; a lone surrogate encodes as U+FFFD
  }
  return bytes;
}

/** Text up to MESSAGE_MAX_BYTES of UTF-8; may be empty or blank. */
export const messageTextSchema = z
  .string()
  // Cheap pre-check: every UTF-16 unit is at least one UTF-8 byte.
  .max(MESSAGE_MAX_BYTES, `At most ${MESSAGE_MAX_BYTES} bytes`)
  .refine((s) => utf8Length(s) <= MESSAGE_MAX_BYTES, `At most ${MESSAGE_MAX_BYTES} bytes`);

/** A text message's body: non-empty unless a file is attached (§7). */
export const messageBodySchema = messageTextSchema.refine(
  (s) => s.trim().length > 0,
  'Message is empty',
);

/** The message a new one replies to (same chat; checked by the server). */
const replyToIdSchema = z.number().int().positive().optional();

/** Text fields of a multipart (file) message. The comment goes on the attachment. */
export const FileMessageFields = z.object({
  comment: messageTextSchema
    .transform((s) => s.trim() || null)
    .nullable()
    .default(null),
  /** Multipart fields are strings; empty means "not a reply". */
  replyToId: z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : Number(v)),
    replyToIdSchema,
  ),
});

export const MessageIdParams = z.object({ id: z.coerce.number().int().positive() });

/** PATCH /messages/:id. For a file message this is its comment and may be empty. */
export const EditMessageRequest = z.object({ body: messageTextSchema });
export type EditMessageRequest = z.input<typeof EditMessageRequest>;

export const ChatSummary = z.object({
  id: z.string().uuid(),
  kind: z.enum(['room', 'dm']),
  name: z.string().nullable(),
  description: z.string().nullable(),
  visibility: z.enum(['public', 'private']).nullable(),
  /** The caller's role in this chat (always `member` in a DM). */
  role: MemberRole,
  /** DMs only. `peer` is null if the other account was deleted. */
  dm: z
    .object({
      peer: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
      /** R4/R5: friends and no ban either way. Otherwise the history is read-only. */
      canPost: z.boolean(),
    })
    .nullable(),
  /** Messages from others after my read marker, capped at UNREAD_CAP (show "99+"). */
  unread: z.number().int().min(0),
  /** My read marker; the "New" divider goes after it. null = nothing read yet. */
  lastReadMessageId: z.number().int().nullable(),
});
export type ChatSummary = z.infer<typeof ChatSummary>;

export const ChatListResponse = z.object({ chats: z.array(ChatSummary) });
export type ChatListResponse = z.infer<typeof ChatListResponse>;

export const ChatResponse = z.object({ chat: ChatSummary });
export type ChatResponse = z.infer<typeof ChatResponse>;

export const Message = z.object({
  id: z.number().int(),
  chatId: z.string().uuid(),
  /** null once the author deleted their account. */
  author: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
  /** Empty for a file-only message; the file's comment is on the attachment. */
  body: z.string(),
  attachments: z.array(Attachment),
  replyToId: z.number().int().nullable(),
  /** The quoted original. `deleted`: it was removed after the reply (§7). */
  replyTo: z
    .object({
      id: z.number().int(),
      author: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
      preview: z.string(),
      deleted: z.boolean(),
    })
    .nullable(),
  editedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Message = z.infer<typeof Message>;

export const ChatIdParams = z.object({ id: z.string().uuid() });

export const HistoryQuery = z.object({
  /** Return messages with id < before (exclusive). Omit for the newest page. */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(HISTORY_PAGE_MAX).default(HISTORY_PAGE_DEFAULT),
});
export type HistoryQuery = z.input<typeof HistoryQuery>;

export const HistoryResponse = z.object({
  /** Newest first. */
  messages: z.array(Message),
  hasMore: z.boolean(),
});
export type HistoryResponse = z.infer<typeof HistoryResponse>;

export const SendMessageRequest = z.object({ body: messageBodySchema, replyToId: replyToIdSchema });
export type SendMessageRequest = z.input<typeof SendMessageRequest>;

export const SendMessageResponse = z.object({ message: Message });
export type SendMessageResponse = z.infer<typeof SendMessageResponse>;

/** POST /chats/:id/read. Without messageId: up to the newest message. */
export const MarkReadRequest = z.object({ messageId: z.number().int().positive().optional() });
export type MarkReadRequest = z.input<typeof MarkReadRequest>;

export const MarkReadResponse = z.object({ lastReadMessageId: z.number().int().nullable() });
export type MarkReadResponse = z.infer<typeof MarkReadResponse>;
