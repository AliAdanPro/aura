import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { extname, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, activeModel, config } from './config.ts';
import { initDatabase } from './db/index.ts';
import {
  HttpError, Router, buildCookie, parseCookies, readBody, sendJson,
  type AuthUser, type Ctx,
} from './http/http.ts';
import { SESSION_COOKIE, purgeExpiredSessions, userForToken } from './auth/sessions.ts';
import { registerAuthRoutes } from './modules/auth.routes.ts';
import { registerChatRoutes } from './modules/chat.routes.ts';
import { unauthorized } from './http/http.ts';

const router = new Router();
registerAuthRoutes(router);
registerChatRoutes(router);

router.get('/api/health', () => ({
  ok: true,
  aiProvider: config.ai.provider,
  time: new Date().toISOString(),
}));

const STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Serves the built SPA in production. Unknown paths fall through to index.html
 * so client-side routing works on a hard refresh.
 */
function serveStatic(pathname: string, ctx: Ctx): boolean {
  if (!existsSync(config.webDist)) return false;

  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = normalize(join(config.webDist, relative));

  // Guard against traversal out of the dist directory.
  if (!resolved.startsWith(config.webDist + sep) && resolved !== config.webDist) return false;

  const target = existsSync(resolved) && extname(resolved) !== ''
    ? resolved
    : join(config.webDist, 'index.html');
  if (!existsSync(target)) return false;

  const bytes = readFileSync(target);
  const isHtml = extname(target) === '.html';

  ctx.res.writeHead(200, {
    'content-type': STATIC_TYPES[extname(target)] ?? 'application/octet-stream',
    'content-length': bytes.length,
    'cache-control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  ctx.res.end(bytes);
  return true;
}

/** Endpoints reachable without a session. Everything else requires one. */
const PUBLIC_ROUTES = new Set([
  'POST /api/auth/signup',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'POST /api/auth/request-reset',
  'POST /api/auth/reset-password',
  'GET /api/health',
  'GET /api/status',
]);

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  const method = (req.method ?? 'GET').toUpperCase();

  const cookies = parseCookies(req.headers.cookie);
  let user: AuthUser | null = null;
  try {
    user = await userForToken(cookies[SESSION_COOKIE]);
  } catch {
    user = null;
  }

  const ctx: Ctx = {
    req,
    res,
    method,
    path: pathname,
    params: {},
    query: url.searchParams,
    cookies,
    user,
    requireUser: () => {
      if (!user) throw unauthorized();
      return user;
    },
    body: async <T,>(): Promise<T> => {
      const raw = await readBody(req, 2 * 1024 * 1024);
      if (raw.length === 0) return {} as T;
      try {
        return JSON.parse(raw.toString('utf8')) as T;
      } catch {
        throw new HttpError(400, 'Request body must be valid JSON.');
      }
    },
    rawBody: () => readBody(req, config.maxUploadBytes),
    setCookie: (name, value, maxAge) => {
      res.setHeader('set-cookie', buildCookie(name, value, maxAge));
    },
    clearCookie: (name) => {
      res.setHeader('set-cookie', `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    },
  };

  try {
    if (pathname.startsWith('/api/')) {
      const match = router.match(method, pathname);
      if (!match) throw new HttpError(404, `No route for ${method} ${pathname}`);

      const key = `${method} ${pathname}`;
      if (!PUBLIC_ROUTES.has(key) && !user) throw unauthorized();

      ctx.params = match.params;
      const result = await match.handler(ctx);

      // A handler that wrote the response itself returns undefined.
      if (result === undefined) {
        if (!res.writableEnded) sendJson(res, 204, null);
        return;
      }
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && serveStatic(pathname, ctx)) return;

    if (method === 'GET') {
      sendJson(res, 404, {
        error: 'The web app has not been built yet. Run "npm run build", or use the Vite dev server.',
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    if (res.writableEnded) return;

    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message, details: error.details ?? undefined });
      return;
    }

    console.error('[server] Unhandled error:', error);
    sendJson(res, 500, {
      error: config.isProduction
        ? 'Something went wrong.'
        : `Server error: ${(error as Error).message}`,
    });
  }
});

/**
 * Runs a backup on startup if the newest one is over a day old.
 *
 * Backups that rely on someone remembering to run them are backups that don't
 * exist. This is fire-and-forget: a failure here must never stop the app from
 * starting, so it only logs.
 */
function backupIfStale(): void {
  try {
    const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
    const candidates = [
      join(home, 'OneDrive', 'Aura Backups'),
      join(home, 'Google Drive', 'Aura Backups'),
      join(home, 'Dropbox', 'Aura Backups'),
      join(ROOT, 'backups'),
    ];

    const newest = candidates
      .filter((dir) => existsSync(dir))
      .flatMap((dir) =>
        readdirSync(dir)
          .filter((name) => name.startsWith('aura-backup-') && name.endsWith('.zip'))
          .map((name) => statSync(join(dir, name)).mtimeMs),
      )
      .reduce((latest, time) => Math.max(latest, time), 0);

    if (Date.now() - newest < 24 * 60 * 60 * 1000) return;

    const child = spawn(process.execPath, [join(ROOT, 'scripts', 'backup.mjs')], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    console.log('  (running a daily backup in the background)');
  } catch {
    // Never let backup trouble prevent startup.
  }
}

export async function start(): Promise<void> {
  await initDatabase();
  await purgeExpiredSessions();
  backupIfStale();

  server.listen(config.port, config.host, () => {
    console.log(`\n  Aura Wardrobe API`);
    console.log(`  ├─ listening   http://${config.host}:${config.port}`);
    console.log(
      `  ├─ database    ${config.db.url ? `Turso (cloud) — ${config.db.url}` : config.dbPath}`,
    );
    const detail = activeModel()
      ? ` (${activeModel()})`
      : '  ← NOT SET UP YET. Open the Settings page in the app to connect it (free, 2 min).';
    console.log(`  └─ AI provider ${config.ai.provider}${detail}\n`);
  });

  // Hourly housekeeping; unref so it never holds the process open.
  const timer = setInterval(() => void purgeExpiredSessions(), 60 * 60 * 1000);
  timer.unref();
}

// Only auto-start when run directly, so the test suite can import the server
// and drive it against a throwaway database.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  start().catch((error) => {
    console.error('Failed to start:', error);
    process.exit(1);
  });
}
