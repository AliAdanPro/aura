import { config } from '../config.ts';
import { all, get, now, run, uid } from '../db/index.ts';
import type { AuthUser } from '../http/http.ts';
import { hashToken, randomToken } from './crypto.ts';

export const SESSION_COOKIE = 'aura_session';

interface SessionRow {
  user_id: string;
  expires_at: string;
}

export async function createSession(
  userId: string,
  userAgent: string,
): Promise<{ token: string; maxAge: number }> {
  const token = randomToken(32);
  const maxAge = config.sessionDays * 24 * 60 * 60;
  const expiresAt = new Date(Date.now() + maxAge * 1000).toISOString();

  await run(
    `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
    [hashToken(token), userId, now(), expiresAt, userAgent.slice(0, 250)],
  );

  return { token, maxAge };
}

export async function userForToken(token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;

  const session = await get<SessionRow>(
    'SELECT user_id, expires_at FROM sessions WHERE id = ?',
    [hashToken(token)],
  );
  if (!session) return null;

  if (new Date(session.expires_at).getTime() < Date.now()) {
    await run('DELETE FROM sessions WHERE id = ?', [hashToken(token)]);
    return null;
  }

  const user = await get<AuthUser>('SELECT id, email, name FROM users WHERE id = ?', [
    session.user_id,
  ]);
  return user ?? null;
}

export async function destroySession(token: string | undefined): Promise<void> {
  if (!token) return;
  await run('DELETE FROM sessions WHERE id = ?', [hashToken(token)]);
}

export async function destroyAllSessions(userId: string): Promise<void> {
  await run('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

/** Housekeeping so the sessions table cannot grow without bound. */
export async function purgeExpiredSessions(): Promise<void> {
  await run('DELETE FROM sessions WHERE expires_at < ?', [now()]);
  await run('DELETE FROM password_resets WHERE expires_at < ?', [now()]);
}

export async function listSessions(
  userId: string,
): Promise<Array<{ created_at: string; user_agent: string }>> {
  return all('SELECT created_at, user_agent FROM sessions WHERE user_id = ? ORDER BY created_at DESC', [
    userId,
  ]);
}

export function newId(): string {
  return uid();
}
