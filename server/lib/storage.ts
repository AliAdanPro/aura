import { createHash } from 'node:crypto';
import { config } from '../config.ts';
import { get, now, run, uid } from '../db/index.ts';
import { badRequest } from '../http/http.ts';

/**
 * Photo storage.
 *
 * Bytes go into the database rather than onto disk. That looks unusual, but the
 * free hosts that stay awake have no permanent filesystem — anything written
 * there disappears on the next restart. Since the browser already downscales
 * images to roughly 200KB before upload, a few thousand photos still fit
 * comfortably in a free database tier, and they survive the server being
 * replaced entirely.
 *
 * Files are content-addressed by SHA-256, so uploading the same picture twice
 * stores it once.
 */

export interface FileRecord {
  id: string;
  user_id: string;
  sha256: string;
  ext: string;
  mime: string;
  bytes: number;
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

export function extensionForMime(mime: string): string {
  const ext = MIME_EXT[mime.toLowerCase().split(';')[0].trim()];
  if (!ext) throw badRequest(`Unsupported image type "${mime}". Use JPEG, PNG, WebP or AVIF.`);
  return ext;
}

/**
 * Sniff the real type from magic bytes rather than trusting the Content-Type
 * header — a client claiming image/png while sending something else should not
 * be stored as an image.
 */
export function detectMime(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buffer.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (brand.startsWith('avif') || brand.startsWith('mif1')) return 'image/avif';
  }
  return null;
}

/**
 * The declared Content-Type is accepted but never trusted — the real type is
 * always taken from the file's magic bytes.
 */
export async function saveImage(userId: string, buffer: Buffer): Promise<FileRecord> {
  if (buffer.length === 0) throw badRequest('Empty upload');
  if (buffer.length > config.maxUploadBytes) {
    throw badRequest(`Image is larger than ${Math.round(config.maxUploadBytes / 1024 / 1024)}MB`);
  }

  const sniffed = detectMime(buffer);
  if (!sniffed) throw badRequest('That file does not look like an image.');

  const mime = sniffed;
  const ext = extensionForMime(mime);
  const sha = createHash('sha256').update(buffer).digest('hex');

  const existing = await get<FileRecord>(
    'SELECT id, user_id, sha256, ext, mime, bytes FROM files WHERE user_id = ? AND sha256 = ?',
    [userId, sha],
  );
  if (existing) return existing;

  const id = uid();
  await run(
    `INSERT INTO files (id, user_id, sha256, ext, mime, bytes, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, sha, ext, mime, buffer.length, new Uint8Array(buffer), now()],
  );

  return { id, user_id: userId, sha256: sha, ext, mime, bytes: buffer.length };
}

export async function findFile(userId: string, fileId: string): Promise<FileRecord | undefined> {
  return get<FileRecord>(
    'SELECT id, user_id, sha256, ext, mime, bytes FROM files WHERE id = ? AND user_id = ?',
    [fileId, userId],
  );
}

/** Returns the image bytes, or null if the row has somehow lost its data. */
export async function readFileBytes(userId: string, fileId: string): Promise<Buffer | null> {
  const row = await get<{ data: unknown }>(
    'SELECT data FROM files WHERE id = ? AND user_id = ?',
    [fileId, userId],
  );
  if (!row?.data) return null;

  const value = row.data;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  return null;
}

/** Removes a file once no photo row still points at it. */
export async function releaseFile(userId: string, fileId: string): Promise<void> {
  const stillUsed = await get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM memory_photos
     WHERE (file_id = ? OR thumb_file_id = ?)`,
    [fileId, fileId],
  );
  if (Number(stillUsed?.count ?? 0) > 0) return;

  await run('DELETE FROM files WHERE id = ? AND user_id = ?', [fileId, userId]);
}

export async function totalStorageBytes(userId: string): Promise<number> {
  const row = await get<{ total: number | null }>(
    'SELECT SUM(bytes) AS total FROM files WHERE user_id = ?',
    [userId],
  );
  return Number(row?.total ?? 0);
}
