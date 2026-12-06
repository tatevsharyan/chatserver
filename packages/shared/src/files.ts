import { z } from 'zod';

/** DESIGN.md §9: images up to 3 MB, other files up to 20 MB. */
export const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const FILE_MAX_BYTES = 20 * 1024 * 1024;
/** Longest original filename we keep (longer names are cut, keeping the extension). */
export const FILENAME_MAX = 255;
/** Bytes needed to recognise an image. */
export const SNIFF_BYTES = 12;

export const Attachment = z.object({
  id: z.string().uuid(),
  /** Original filename, for display and downloads. */
  name: z.string(),
  size: z.number().int(),
  /** Decided from the bytes (PNG, JPEG, GIF, WebP). Only images get inline previews. */
  isImage: z.boolean(),
  comment: z.string().nullable(),
});
export type Attachment = z.infer<typeof Attachment>;

const startsWith = (b: Uint8Array, sig: number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);

/**
 * The image type of a file from its first bytes, or null if it isn't one we
 * preview. Names and client-sent types are never trusted. SVG is deliberately
 * not an image here: it can carry scripts, so it's only ever downloaded.
 */
export function sniffImage(head: Uint8Array): string | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, [0x47, 0x49, 0x46, 0x38])) return 'image/gif'; // "GIF8"
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp'; // "RIFF....WEBP"
  }
  return null;
}

/** The size limit that applies to a file, given whether it is an image. */
export const sizeLimit = (isImage: boolean) => (isImage ? IMAGE_MAX_BYTES : FILE_MAX_BYTES);

export const formatBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(0)} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;

export const FileIdParams = z.object({ id: z.string().uuid() });
export const FileQuery = z.object({ inline: z.enum(['1', 'true']).optional() });
