import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  FILENAME_MAX,
  SNIFF_BYTES,
  formatBytes,
  sizeLimit,
  sniffImage,
  type Attachment,
} from '@chat/shared';
import type { AttachmentRow } from '../db/schema.js';
import { HttpError } from '../http/errors.js';

/*
 * Attachment bytes on the files volume (DESIGN.md §9): <FILES_DIR>/<chat_id>/<uuid>.
 * Only uuids touch the filesystem; the original name lives in the DB. Files
 * are never served statically: GET /files/:id checks current membership (R8).
 */

/** A file streamed to disk under a temporary name, not yet tied to a message. */
export interface StagedFile {
  id: string;
  /** Relative to FILES_DIR; becomes attachments.storage_path. */
  storagePath: string;
  tmpPath: string;
  finalPath: string;
  originalName: string;
  mime: string;
  isImage: boolean;
  sizeBytes: number;
}

const tooLarge = (isImage: boolean) =>
  new HttpError(
    413,
    'file_too_large',
    isImage
      ? `Images can be at most ${formatBytes(sizeLimit(true))}`
      : `Files can be at most ${formatBytes(sizeLimit(false))}`,
  );

/**
 * A display-safe original name: no directories, no control characters, at
 * most FILENAME_MAX characters (keeping the extension). It is only ever
 * stored and shown, never used as a path.
 */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export function cleanFilename(raw: string | undefined): string {
  let name = (raw ?? '').split(/[\\/]/).pop()!.replace(CONTROL_CHARS, '').trim();
  if (!name || name === '.' || name === '..') name = 'file';
  if (name.length > FILENAME_MAX) {
    const ext = path.extname(name).slice(0, 20);
    name = name.slice(0, FILENAME_MAX - ext.length) + ext;
  }
  return name;
}

/**
 * Streams an upload to <chat dir>/<uuid>.part, sniffing the first bytes and
 * enforcing the limit for that kind while streaming, so an oversized upload
 * stops early. `truncated` is the multipart plugin's own hard cap.
 */
export async function stageUpload(
  filesDir: string,
  chatId: string,
  upload: { file: Readable & { truncated?: boolean }; filename?: string },
): Promise<StagedFile> {
  const id = randomUUID();
  const dir = path.join(filesDir, chatId);
  await mkdir(dir, { recursive: true });
  const finalPath = path.join(dir, id);
  const tmpPath = `${finalPath}.part`;

  let head = Buffer.alloc(0);
  let mime: string | null = null;
  let size = 0;
  const out = createWriteStream(tmpPath);
  try {
    await pipeline(
      upload.file,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          if (head.length < SNIFF_BYTES) {
            head = Buffer.concat([head, chunk]).subarray(0, SNIFF_BYTES);
            mime = sniffImage(head);
          }
          size += chunk.length;
          // While fewer than SNIFF_BYTES have arrived we can't know the kind
          // yet; the file limit is the safe bound then.
          if (size > sizeLimit(head.length >= SNIFF_BYTES && mime !== null)) {
            throw tooLarge(mime !== null);
          }
          yield chunk;
        }
      },
      out,
    );
    if (upload.file.truncated) throw tooLarge(false);
    const isImage = mime !== null;
    if (size > sizeLimit(isImage)) throw tooLarge(isImage); // short files decided late
    if (size === 0) throw new HttpError(400, 'empty_file', 'The file is empty');
    return {
      id,
      storagePath: path.join(chatId, id),
      tmpPath,
      finalPath,
      originalName: cleanFilename(upload.filename),
      mime: mime ?? 'application/octet-stream',
      isImage,
      sizeBytes: size,
    };
  } catch (err) {
    // The stream opens its file asynchronously: deleting before it has closed
    // can race with the open and leave the .part behind.
    if (!out.closed) await new Promise<void>((resolve) => out.once('close', () => resolve()));
    await rm(tmpPath, { force: true });
    // Don't leave the rest of an oversized upload unread.
    upload.file.resume();
    throw err;
  }
}

/** Moves a staged file to its final name (call once its DB rows are written). */
export const commitStaged = (f: StagedFile) => rename(f.tmpPath, f.finalPath);

/** Removes a staged file and its final copy, if either exists. */
export async function discardStaged(f: StagedFile): Promise<void> {
  await rm(f.tmpPath, { force: true });
  await rm(f.finalPath, { force: true });
}

export function toAttachment(row: AttachmentRow): Attachment {
  return {
    id: row.id,
    name: row.originalName,
    size: row.sizeBytes,
    isImage: row.isImage,
    comment: row.comment,
  };
}

/** RFC 6266 / 5987: an ASCII fallback plus the exact UTF-8 name. */
export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const utf8 = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** Opens a stored file, or null if it's missing on disk. */
export async function openStored(
  filesDir: string,
  storagePath: string,
): Promise<{ stream: Readable; size: number } | null> {
  const full = path.join(filesDir, storagePath);
  try {
    const info = await stat(full);
    return { stream: createReadStream(full), size: info.size };
  } catch {
    return null;
  }
}
