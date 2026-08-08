/**
 * The whole schema.
 *
 * The design rule: **one table holds everything the assistant remembers.**
 * A hoodie, "I'm 178cm", and "I've gone off blue" are all rows in `memories`,
 * distinguished only by `kind`. Resisting the urge to add an `items` table with
 * forty columns is the single most important constraint in this project — the
 * product is recall, not inventory.
 *
 * Everything else here is plumbing: accounts, sessions, files, chat log.
 */
/**
 * No PRAGMA statements in here. Turso rejects them over its HTTP protocol with
 * a bare "HTTP status 400", which would break startup in production with an
 * error that explains nothing. They are applied separately, and only for a
 * local file, in `initDatabase`.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,        -- sha256 of the cookie token
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  user_agent  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS password_resets (
  id         TEXT PRIMARY KEY,         -- sha256 of the reset token
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT
);

/**
 * THE table.
 *
 *  kind    what sort of thing this is (item, preference, body, ...)
 *  title   short label the user would recognise: "Black Puma hoodie"
 *  body    the fuller detail, in prose
 *  attrs   free-form JSON the model fills in (brand, colour, size, price...).
 *          Deliberately schemaless: the model decides what's worth structuring,
 *          so adding a new kind of detail never needs a migration.
 *  pinned  always include in context, even when trimming
 */
CREATE TABLE IF NOT EXISTS memories (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL DEFAULT 'note',
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  attrs        TEXT NOT NULL DEFAULT '{}',
  pinned       INTEGER NOT NULL DEFAULT 0,
  archived_at  TEXT,
  source       TEXT NOT NULL DEFAULT 'chat',   -- chat | manual | import
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, archived_at);
CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(user_id, kind);

/**
 * Photos live in the database, not on disk.
 *
 * The free hosts that never sleep have no permanent storage, so anything
 * written to disk vanishes on restart. For an app whose promise is "it never
 * forgets", losing your pictures is not an acceptable footnote. Images are
 * downscaled in the browser first (~200KB each), so even thousands of them sit
 * comfortably inside a free database tier.
 */
CREATE TABLE IF NOT EXISTS files (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256     TEXT NOT NULL,
  ext        TEXT NOT NULL,
  mime       TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  data       BLOB,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_user_hash ON files(user_id, sha256);

/** Photos attach to a memory once the assistant has identified what they show. */
CREATE TABLE IF NOT EXISTS memory_photos (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memory_id     TEXT REFERENCES memories(id) ON DELETE CASCADE,
  file_id       TEXT NOT NULL REFERENCES files(id),
  thumb_file_id TEXT REFERENCES files(id),
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_photos ON memory_photos(memory_id);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT 'New chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL,          -- user | assistant
  content         TEXT NOT NULL,
  /** What the assistant remembered on this turn, so the UI can show receipts. */
  memory_ops      TEXT NOT NULL DEFAULT '[]',
  photo_ids       TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
`;
