import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Copies everything — database and photos — into one dated zip.
 *
 * Two things this has to get right:
 *
 *  1. The database is usually open by the running app, so it is snapshotted
 *     with SQLite's `VACUUM INTO` rather than copied byte-for-byte. That
 *     produces a consistent single file even mid-write; plain copying can
 *     capture a torn database plus orphaned -wal/-shm files.
 *
 *  2. `Compress-Archive` failures are non-terminating, so PowerShell exits 0
 *     having written nothing. The zip is verified to exist afterwards — a
 *     backup that silently does nothing is worse than no backup at all.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data');
const dbPath = join(dataDir, 'aura.db');

if (!existsSync(dataDir)) {
  console.error('\n  No data folder yet — nothing to back up.\n');
  process.exit(1);
}

function pickDestination() {
  const home = homedir();
  const cloud = [
    { path: join(home, 'OneDrive'), label: 'OneDrive' },
    { path: join(home, 'Google Drive'), label: 'Google Drive' },
    { path: join(home, 'My Drive'), label: 'Google Drive' },
    { path: join(home, 'Dropbox'), label: 'Dropbox' },
  ];

  for (const candidate of cloud) {
    if (existsSync(candidate.path)) {
      const target = join(candidate.path, 'Aura Backups');
      mkdirSync(target, { recursive: true });
      return { target, label: candidate.label, isCloud: true };
    }
  }

  const target = join(root, 'backups');
  mkdirSync(target, { recursive: true });
  return { target, label: 'this computer', isCloud: false };
}

const { target, label, isCloud } = pickDestination();
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const archive = join(target, `aura-backup-${stamp}.zip`);
const staging = mkdtempSync(join(tmpdir(), 'aura-backup-'));

try {
  // A consistent snapshot of the database, safe to take while the app runs.
  if (existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare('VACUUM INTO ?').run(join(staging, 'aura.db'));
    } finally {
      db.close();
    }
  }

  const uploads = join(dataDir, 'uploads');
  if (existsSync(uploads)) {
    cpSync(uploads, join(staging, 'uploads'), { recursive: true });
  }

  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `$ErrorActionPreference='Stop'; Compress-Archive -Path "${staging}\\*" -DestinationPath "${archive}" -Force`,
    ],
    { stdio: 'pipe' },
  );

  if (!existsSync(archive)) {
    throw new Error('the zip was not created (nothing was written)');
  }
} catch (error) {
  console.error(`\n  Backup FAILED: ${error.message}\n`);
  console.error('  Your data has NOT been backed up. Copy the data folder manually:');
  console.error(`  ${dataDir}\n`);
  process.exit(1);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

// Keep the ten most recent so this can run often without filling the disk.
const previous = readdirSync(target)
  .filter((name) => name.startsWith('aura-backup-') && name.endsWith('.zip'))
  .map((name) => ({ name, path: join(target, name) }))
  .filter((entry) => existsSync(entry.path))
  .sort((a, b) => statSync(b.path).mtimeMs - statSync(a.path).mtimeMs);

for (const stale of previous.slice(10)) {
  try {
    unlinkSync(stale.path);
  } catch {
    // Not worth failing a successful backup over.
  }
}

const sizeMb = (statSync(archive).size / 1024 / 1024).toFixed(2);

console.log(`\n  Backed up to ${label}`);
console.log(`  ├─ file  ${archive}`);
console.log(`  ├─ size  ${sizeMb} MB`);
console.log(`  └─ kept  ${Math.min(previous.length, 10)} backup(s) in total\n`);

if (!isCloud) {
  console.log('  No OneDrive, Google Drive or Dropbox folder was found, so this backup');
  console.log('  is on the same computer as the original. Copy it somewhere else too.\n');
}
