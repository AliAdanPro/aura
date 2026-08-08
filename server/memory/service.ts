import { all, get, now, parseJson, run, toJson, uid } from '../db/index.ts';
import { notFound } from '../http/http.ts';

/**
 * Everything the assistant knows about you.
 *
 * There is deliberately no `items` table, no `preferences` table and no
 * `profile` table — a hoodie and "I've gone off blue" differ only by `kind`.
 * That keeps the write path trivial (the model calls one tool) and means a new
 * category of thing to remember never needs a migration.
 */

export const KINDS = ['item', 'preference', 'body', 'lifestyle', 'goal', 'event', 'note'] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABELS: Record<Kind, string> = {
  item: 'Things you own',
  preference: 'Preferences',
  body: 'Body & sizing',
  lifestyle: 'Lifestyle',
  goal: 'Goals',
  event: 'Events',
  note: 'Notes',
};

export interface MemoryPhoto {
  id: string;
  url: string;
  thumbUrl: string;
}

export interface Memory {
  id: string;
  kind: Kind;
  title: string;
  body: string;
  attrs: Record<string, unknown>;
  pinned: boolean;
  archived: boolean;
  source: string;
  createdAt: string;
  updatedAt: string;
  photos: MemoryPhoto[];
}

interface MemoryRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  attrs: string;
  pinned: number;
  archived_at: string | null;
  source: string;
  created_at: string;
  updated_at: string;
}

async function photosFor(memoryIds: string[]): Promise<Map<string, MemoryPhoto[]>> {
  const grouped = new Map<string, MemoryPhoto[]>();
  if (memoryIds.length === 0) return grouped;

  const placeholders = memoryIds.map(() => '?').join(',');
  const rows = await all<{ id: string; memory_id: string; file_id: string; thumb_file_id: string | null }>(
    `SELECT id, memory_id, file_id, thumb_file_id FROM memory_photos
     WHERE memory_id IN (${placeholders}) ORDER BY created_at`,
    memoryIds,
  );

  for (const row of rows) {
    const list = grouped.get(row.memory_id) ?? [];
    list.push({
      id: row.id,
      url: `/api/files/${row.file_id}`,
      thumbUrl: `/api/files/${row.thumb_file_id ?? row.file_id}`,
    });
    grouped.set(row.memory_id, list);
  }
  return grouped;
}

function mapMemory(row: MemoryRow, photos: MemoryPhoto[]): Memory {
  return {
    id: row.id,
    kind: (KINDS as readonly string[]).includes(row.kind) ? (row.kind as Kind) : 'note',
    title: row.title,
    body: row.body,
    attrs: parseJson<Record<string, unknown>>(row.attrs, {}),
    pinned: Number(row.pinned) === 1,
    archived: row.archived_at !== null,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    photos,
  };
}

export interface MemoryFilters {
  kind?: string;
  search?: string;
  includeArchived?: boolean;
  limit?: number;
}

export async function listMemories(userId: string, filters: MemoryFilters = {}): Promise<Memory[]> {
  const where: string[] = ['user_id = ?'];
  const params: Array<string | number> = [userId];

  if (!filters.includeArchived) where.push('archived_at IS NULL');
  if (filters.kind) {
    where.push('kind = ?');
    params.push(filters.kind);
  }
  if (filters.search) {
    where.push('(LOWER(title) LIKE ? OR LOWER(body) LIKE ? OR LOWER(attrs) LIKE ?)');
    const needle = `%${filters.search.toLowerCase()}%`;
    params.push(needle, needle, needle);
  }

  const rows = await all<MemoryRow>(
    `SELECT * FROM memories WHERE ${where.join(' AND ')}
     ORDER BY pinned DESC, updated_at DESC LIMIT ?`,
    [...params, Math.min(filters.limit ?? 1000, 5000)],
  );

  const photos = await photosFor(rows.map((row) => row.id));
  return rows.map((row) => mapMemory(row, photos.get(row.id) ?? []));
}

export async function findMemory(userId: string, id: string): Promise<Memory | null> {
  const row = await get<MemoryRow>('SELECT * FROM memories WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!row) return null;
  const photos = await photosFor([row.id]);
  return mapMemory(row, photos.get(row.id) ?? []);
}

export async function requireMemory(userId: string, id: string): Promise<Memory> {
  const memory = await findMemory(userId, id);
  if (!memory) throw notFound('That memory does not exist.');
  return memory;
}

export interface MemoryInput {
  kind?: string;
  title: string;
  body?: string;
  attrs?: Record<string, unknown>;
  pinned?: boolean;
  source?: string;
}

function normaliseKind(kind: string | undefined): Kind {
  const value = (kind ?? 'note').toLowerCase().trim();
  return (KINDS as readonly string[]).includes(value) ? (value as Kind) : 'note';
}

export async function createMemory(userId: string, input: MemoryInput): Promise<Memory> {
  const id = uid();
  const timestamp = now();

  await run(
    `INSERT INTO memories (id, user_id, kind, title, body, attrs, pinned, archived_at, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    [
      id, userId, normaliseKind(input.kind),
      input.title.slice(0, 200),
      (input.body ?? '').slice(0, 4000),
      toJson(input.attrs ?? {}),
      input.pinned ? 1 : 0,
      input.source ?? 'chat',
      timestamp, timestamp,
    ],
  );

  return requireMemory(userId, id);
}

export async function updateMemory(
  userId: string,
  id: string,
  patch: Partial<MemoryInput>,
): Promise<Memory> {
  const existing = await requireMemory(userId, id);

  const sets: string[] = [];
  const params: Array<string | number | null> = [];

  if (patch.kind !== undefined) {
    sets.push('kind = ?');
    params.push(normaliseKind(patch.kind));
  }
  if (patch.title !== undefined) {
    sets.push('title = ?');
    params.push(patch.title.slice(0, 200));
  }
  if (patch.body !== undefined) {
    sets.push('body = ?');
    params.push(patch.body.slice(0, 4000));
  }
  if (patch.attrs !== undefined) {
    // Merge rather than replace: the model usually supplies only what changed.
    sets.push('attrs = ?');
    params.push(toJson({ ...existing.attrs, ...patch.attrs }));
  }
  if (patch.pinned !== undefined) {
    sets.push('pinned = ?');
    params.push(patch.pinned ? 1 : 0);
  }

  if (sets.length > 0) {
    sets.push('updated_at = ?');
    params.push(now(), id, userId);
    await run(`UPDATE memories SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, params);
  }

  return requireMemory(userId, id);
}

/**
 * Archiving, not deleting, is the default for the assistant. "I don't wear this
 * anymore" should not destroy the record — knowing what someone stopped wearing
 * is useful, and an irreversible tool call is a bad thing to hand a model.
 */
export async function archiveMemory(userId: string, id: string): Promise<Memory> {
  await requireMemory(userId, id);
  await run('UPDATE memories SET archived_at = ?, updated_at = ? WHERE id = ? AND user_id = ?', [
    now(), now(), id, userId,
  ]);
  return requireMemory(userId, id);
}

export async function restoreMemory(userId: string, id: string): Promise<Memory> {
  await requireMemory(userId, id);
  await run('UPDATE memories SET archived_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?', [
    now(), id, userId,
  ]);
  return requireMemory(userId, id);
}

/** Hard delete stays a human-only action, reachable from the Memories page. */
export async function deleteMemory(userId: string, id: string): Promise<void> {
  await requireMemory(userId, id);
  await run('DELETE FROM memory_photos WHERE memory_id = ? AND user_id = ?', [id, userId]);
  await run('DELETE FROM memories WHERE id = ? AND user_id = ?', [id, userId]);
}

export async function attachPhoto(
  userId: string,
  memoryId: string | null,
  fileId: string,
  thumbFileId: string | null,
): Promise<string> {
  const id = uid();
  await run(
    `INSERT INTO memory_photos (id, user_id, memory_id, file_id, thumb_file_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, userId, memoryId, fileId, thumbFileId, now()],
  );
  return id;
}

/** Links photos that arrived with a message to whatever memory they turned into. */
export async function assignPhotosToMemory(
  userId: string,
  photoIds: string[],
  memoryId: string,
): Promise<void> {
  for (const photoId of photoIds) {
    await run(
      'UPDATE memory_photos SET memory_id = ? WHERE id = ? AND user_id = ? AND memory_id IS NULL',
      [memoryId, photoId, userId],
    );
  }
}

export async function memoryStats(userId: string): Promise<{
  total: number;
  byKind: Record<string, number>;
  archived: number;
}> {
  const byKind: Record<string, number> = {};
  for (const row of await all<{ kind: string; count: number }>(
    'SELECT kind, COUNT(*) AS count FROM memories WHERE user_id = ? AND archived_at IS NULL GROUP BY kind',
    [userId],
  )) {
    byKind[row.kind] = Number(row.count);
  }

  const total = await get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM memories WHERE user_id = ? AND archived_at IS NULL',
    [userId],
  );
  const archived = await get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM memories WHERE user_id = ? AND archived_at IS NOT NULL',
    [userId],
  );

  return {
    total: Number(total?.count ?? 0),
    byKind,
    archived: Number(archived?.count ?? 0),
  };
}
