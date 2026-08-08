import { createClient, type Client, type InValue } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { SCHEMA_SQL } from './schema.ts';

/**
 * The database.
 *
 * One client covers both cases: a local file during development, and Turso
 * (hosted SQLite) in production. That's the whole reason for libsql rather than
 * Node's built-in `node:sqlite` — the free hosts that never sleep have no
 * permanent disk, so the data has to live somewhere that isn't the server.
 *
 * Everything is async as a result. There are no transactions in the codebase,
 * which keeps that simple.
 */

export type Row = Record<string, unknown>;
export type Param = InValue;

let client: Client | null = null;

function url(): string {
  if (config.db.url) return config.db.url;
  // libsql wants a URL, not a path, and on Windows backslashes must be flipped.
  return `file:${config.dbPath.replace(/\\/g, '/')}`;
}

export function db(): Client {
  if (!client) {
    client = createClient({
      url: url(),
      ...(config.db.authToken ? { authToken: config.db.authToken } : {}),
    });
  }
  return client;
}

/** Creates tables. Call once at startup, before serving anything. */
export async function initDatabase(): Promise<void> {
  const handle = db();

  // Pragmas apply to a local file only. Turso manages its own storage and
  // answers PRAGMA over HTTP with a bare 400, so sending them there would break
  // startup for no benefit.
  if (!config.db.url) {
    for (const pragma of ['PRAGMA journal_mode = WAL', 'PRAGMA foreign_keys = ON']) {
      try {
        await handle.execute(pragma);
      } catch {
        // Not fatal — the database still works without it.
      }
    }
  }

  await handle.executeMultiple(SCHEMA_SQL);
  await applyColumnMigrations();
}

/**
 * `CREATE TABLE IF NOT EXISTS` does nothing to a table that already exists, so
 * columns added after a database was first created have to be applied by hand.
 * Adding a nullable column is safe and instant, and skipping ones that already
 * exist makes this idempotent.
 */
async function applyColumnMigrations(): Promise<void> {
  const additions: Array<{ table: string; column: string; definition: string }> = [
    // Photos moved from disk into the database.
    { table: 'files', column: 'data', definition: 'BLOB' },
    // Chat messages gained "receipts" of what each turn remembered.
    { table: 'messages', column: 'memory_ops', definition: "TEXT DEFAULT '[]'" },
    { table: 'messages', column: 'photo_ids', definition: "TEXT DEFAULT '[]'" },
  ];

  for (const addition of additions) {
    const info = await db().execute(`PRAGMA table_info(${addition.table})`);
    const existing = info.rows.map((row) => String(row.name));
    if (existing.length === 0 || existing.includes(addition.column)) continue;

    await db().execute(
      `ALTER TABLE ${addition.table} ADD COLUMN ${addition.column} ${addition.definition}`,
    );
    console.log(`[db] Added ${addition.table}.${addition.column}`);
  }
}

export function closeDatabase(): void {
  if (client) {
    client.close();
    client = null;
  }
}

/**
 * libsql returns integers as BigInt when they exceed the safe range, and some
 * drivers return them for plain COUNT(*) too. Normalising here means callers
 * never have to think about it.
 */
function normalise<T>(row: Row): T {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return out as T;
}

export async function all<T = Row>(sql: string, params: Param[] = []): Promise<T[]> {
  const result = await db().execute({ sql, args: params });
  return result.rows.map((row) => normalise<T>(row as unknown as Row));
}

export async function get<T = Row>(sql: string, params: Param[] = []): Promise<T | undefined> {
  const rows = await all<T>(sql, params);
  return rows[0];
}

export async function run(sql: string, params: Param[] = []): Promise<void> {
  await db().execute({ sql, args: params });
}

export function uid(): string {
  return randomUUID();
}

export function now(): string {
  return new Date().toISOString();
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Parse a JSON text column, never throwing on corrupt data. */
export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}
