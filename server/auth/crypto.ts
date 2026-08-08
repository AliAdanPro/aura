import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';

/**
 * scrypt parameters. N=16384 with r=8 is the widely recommended interactive
 * baseline; it costs ~50-100ms per hash here, which is the point.
 */
const SCRYPT_N = 16384;
const SCRYPT_r = 8;
const SCRYPT_p = 1;
const KEY_LEN = 64;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      KEY_LEN,
      { N: SCRYPT_N, r: SCRYPT_r, p: SCRYPT_p, maxmem: 128 * SCRYPT_N * SCRYPT_r * 2 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/** Encoded as `scrypt$N$r$p$saltB64$hashB64` so parameters can change later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${SCRYPT_N}$${SCRYPT_r}$${SCRYPT_p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');

  const key = await new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      expected.length,
      { N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2 },
      (err, out) => (err ? reject(err) : resolve(out)),
    );
  }).catch(() => null);

  if (!key || key.length !== expected.length) return false;
  return timingSafeEqual(key, expected);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Session and reset tokens are stored hashed, so a database leak does not
 * hand out live sessions. sha256 is correct here (the token is already
 * high-entropy, so there is nothing to brute-force).
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
