import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config.ts';

/**
 * Encryption for API keys held in the database.
 *
 * The key lives in the database rather than a config file so that setup is
 * "paste it into the app", and so the same code path works whether Aura runs
 * on a laptop or on a server. Encrypting at rest means a stolen database file
 * doesn't hand over a working API key.
 */

function encryptionKey(): Buffer {
  // Derive a stable 32-byte key from the app secret.
  return createHash('sha256').update(`aura-secret-box:${config.secret}`).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(payload: string): string | null {
  if (!payload) return null;
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;

  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(parts[1], 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[3], 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // Wrong secret, or tampered data. Treat as "no key" rather than crashing —
    // the user can simply paste theirs again.
    return null;
  }
}

/** Shows enough of a key to recognise it, without revealing it. */
export function maskSecret(plain: string): string {
  if (plain.length <= 10) return '••••';
  return `${plain.slice(0, 6)}••••${plain.slice(-4)}`;
}
