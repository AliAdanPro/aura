import { createClient } from '@libsql/client';
import { randomUUID, scrypt as scryptCb, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates (or resets) a throwaway account for trying things out.
 *
 * It exists so you can poke at the app — say odd things, delete memories, see
 * what it saves — without any of it landing in your real account. Running it
 * again wipes the demo clean.
 */
const scrypt = promisify(scryptCb);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const EMAIL = 'demo@aura.local';
const PASSWORD = 'demo12345';

const url = process.env.TURSO_DATABASE_URL
  ? process.env.TURSO_DATABASE_URL
  : `file:${join(root, 'data', 'aura.db').replace(/\\/g, '/')}`;

const db = createClient({
  url,
  ...(process.env.TURSO_AUTH_TOKEN ? { authToken: process.env.TURSO_AUTH_TOKEN } : {}),
});

// Same format the app uses, so the password verifies normally.
const salt = randomBytes(16);
const key = await scrypt(PASSWORD.normalize('NFKC'), salt, 64, {
  N: 16384, r: 8, p: 1, maxmem: 128 * 16384 * 8 * 2,
});
const hash = `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;

const existing = await db.execute({
  sql: 'SELECT id FROM users WHERE email = ?',
  args: [EMAIL],
});

if (existing.rows.length > 0) {
  // Cascade deletes take the memories, chats and photos with it.
  await db.execute({ sql: 'DELETE FROM users WHERE email = ?', args: [EMAIL] });
  console.log('  Wiped the previous demo account.');
}

const id = randomUUID();
const stamp = new Date().toISOString();
await db.execute({
  sql: `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
  args: [id, EMAIL, hash, 'Demo', stamp, stamp],
});

console.log('\n  Demo account ready — empty, and separate from your real one.');
console.log(`  ├─ email     ${EMAIL}`);
console.log(`  ├─ password  ${PASSWORD}`);
console.log('  └─ run this again any time to wipe it clean\n');

db.close();
