import { aiIsConfigured, config } from '../config.ts';
import { get, now, run, uid } from '../db/index.ts';
import type { Ctx, Router } from '../http/http.ts';
import { HttpError, badRequest, conflict, forbidden, unauthorized } from '../http/http.ts';
import { hashPassword, hashToken, randomToken, verifyPassword } from '../auth/crypto.ts';
import {
  SESSION_COOKIE,
  createSession,
  destroyAllSessions,
  destroySession,
  listSessions,
} from '../auth/sessions.ts';
import { asRecord, email as emailField, password as passwordField, str } from '../lib/validate.ts';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
}

/**
 * Login and reset endpoints are rate-limited in memory. This is deliberately
 * simple: a single-process app doesn't need a shared store, and the goal is
 * blunting online guessing, not surviving a botnet.
 */
const attempts = new Map<string, { count: number; resetAt: number }>();

function rateLimit(key: string, max: number, windowMs: number): void {
  const entry = attempts.get(key);
  const current = Date.now();

  if (!entry || current > entry.resetAt) {
    attempts.set(key, { count: 1, resetAt: current + windowMs });
    return;
  }
  entry.count += 1;
  if (entry.count > max) {
    const seconds = Math.ceil((entry.resetAt - current) / 1000);
    throw new HttpError(429, `Too many attempts. Try again in ${seconds} seconds.`);
  }
}

function clearRateLimit(key: string): void {
  attempts.delete(key);
}

function publicUser(row: { id: string; email: string; name: string }) {
  return { id: row.id, email: row.email, name: row.name };
}

async function signIn(ctx: Ctx, userId: string): Promise<void> {
  const { token, maxAge } = await createSession(userId, String(ctx.req.headers['user-agent'] ?? ''));
  ctx.setCookie(SESSION_COOKIE, token, maxAge);
}

export function registerAuthRoutes(router: Router): void {
  router.post('/api/auth/signup', async (ctx) => {
    if (!config.allowSignup) {
      throw forbidden('Sign-ups are disabled on this instance.');
    }
    const body = asRecord(await ctx.body());
    const address = emailField(body);
    const secret = passwordField(body);
    const name = str(body, 'name', { max: 80 });

    const existing = await get<{ id: string }>('SELECT id FROM users WHERE email = ?', [address]);
    if (existing) throw conflict('An account with that email already exists.');

    const id = uid();
    const timestamp = now();
    await run(
      `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, address, await hashPassword(secret), name, timestamp, timestamp],
    );
    await signIn(ctx, id);

    return { user: { id, email: address, name } };
  });

  router.post('/api/auth/login', async (ctx) => {
    const body = asRecord(await ctx.body());
    const address = emailField(body);
    const secret = String(body.password ?? '');

    rateLimit(`login:${address}`, 10, 15 * 60 * 1000);

    const user = await get<UserRow>(
      'SELECT id, email, name, password_hash FROM users WHERE email = ?',
      [address],
    );

    // Always run a verification so a missing account and a wrong password take
    // comparable time, rather than leaking existence through response latency.
    const reference = user?.password_hash ?? (await hashPassword('placeholder-comparison'));
    const ok = await verifyPassword(secret, reference);

    if (!user || !ok) throw unauthorized('Incorrect email or password.');

    clearRateLimit(`login:${address}`);
    await signIn(ctx, user.id);

    return { user: publicUser(user) };
  });

  router.post('/api/auth/logout', async (ctx) => {
    await destroySession(ctx.cookies[SESSION_COOKIE]);
    ctx.clearCookie(SESSION_COOKIE);
    return { ok: true };
  });

  router.get('/api/auth/me', (ctx) => {
    return {
      user: ctx.user,
      aiConfigured: aiIsConfigured(),
      aiProvider: config.ai.provider,
    };
  });

  router.get('/api/auth/sessions', async (ctx) => {
    const user = ctx.requireUser();
    return { sessions: await listSessions(user.id) };
  });

  router.post('/api/auth/logout-everywhere', async (ctx) => {
    const user = ctx.requireUser();
    await destroyAllSessions(user.id);
    ctx.clearCookie(SESSION_COOKIE);
    return { ok: true };
  });

  router.post('/api/auth/change-password', async (ctx) => {
    const user = ctx.requireUser();
    const body = asRecord(await ctx.body());
    const current = String(body.currentPassword ?? '');
    const next = passwordField(body, 'newPassword');

    const row = await get<UserRow>('SELECT id, email, name, password_hash FROM users WHERE id = ?', [
      user.id,
    ]);
    if (!row || !(await verifyPassword(current, row.password_hash))) {
      throw unauthorized('Your current password is incorrect.');
    }

    await run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      await hashPassword(next),
      now(),
      user.id,
    ]);
    await destroyAllSessions(user.id);
    await signIn(ctx, user.id);

    return { ok: true };
  });

  /**
   * Password reset. With no mail provider configured we cannot send the link,
   * so in development the token is returned in the response and logged. That is
   * intentional and clearly gated — in production it is withheld and the
   * endpoint tells the operator to wire up email.
   */
  router.post('/api/auth/request-reset', async (ctx) => {
    const body = asRecord(await ctx.body());
    const address = emailField(body);
    rateLimit(`reset:${address}`, 5, 15 * 60 * 1000);

    const user = await get<{ id: string }>('SELECT id FROM users WHERE email = ?', [address]);

    // Always report success: this endpoint must not confirm who has an account.
    if (!user) return { ok: true };

    const token = randomToken(32);
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await run(
      `INSERT INTO password_resets (id, user_id, created_at, expires_at, used_at)
       VALUES (?, ?, ?, ?, NULL)`,
      [hashToken(token), user.id, now(), expires],
    );

    if (config.isProduction) {
      console.warn('[auth] Password reset requested but no mail provider is configured.');
      return { ok: true };
    }

    console.log(`[auth] Password reset token for ${address}: ${token}`);
    return { ok: true, devToken: token, note: 'Returned only outside production.' };
  });

  router.post('/api/auth/reset-password', async (ctx) => {
    const body = asRecord(await ctx.body());
    const token = str(body, 'token', { required: true, max: 200 });
    const next = passwordField(body, 'newPassword');

    const record = await get<{ user_id: string; expires_at: string; used_at: string | null }>(
      'SELECT user_id, expires_at, used_at FROM password_resets WHERE id = ?',
      [hashToken(token)],
    );

    if (!record || record.used_at || new Date(record.expires_at).getTime() < Date.now()) {
      throw badRequest('That reset link is invalid or has expired.');
    }

    await run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      await hashPassword(next),
      now(),
      record.user_id,
    ]);
    await run('UPDATE password_resets SET used_at = ? WHERE id = ?', [now(), hashToken(token)]);
    await destroyAllSessions(record.user_id);

    return { ok: true };
  });
}
