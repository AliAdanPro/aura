import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';

/**
 * Test harness.
 *
 * Config reads the environment once at import time, so every variable must be
 * set before the server module is pulled in. Each run gets a fresh temporary
 * data directory, isolated from the real database.
 */
export interface TestContext {
  base: string;
  server: Server;
  dataDir: string;
  close: () => Promise<void>;
}

export async function startTestServer(): Promise<TestContext> {
  const dataDir = mkdtempSync(join(tmpdir(), 'aura-test-'));

  process.env.AURA_DATA_DIR = dataDir;
  process.env.AURA_DB_PATH = join(dataDir, 'test.db');
  process.env.AURA_SECRET = 'test-secret-value-for-suite-only-0123456789';
  process.env.NODE_ENV = 'test';
  // A dummy key so the provider layer is "configured"; every call is
  // intercepted by the mock below, so nothing ever reaches the network.
  process.env.AI_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = 'test-key-not-real';

  const { server } = await import('../index.ts');
  const { initDatabase } = await import('../db/index.ts');
  await initDatabase();

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');

  return {
    base: `http://127.0.0.1:${address.port}`,
    server,
    dataDir,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const { closeDatabase } = await import('../db/index.ts');
      closeDatabase();
      const { setFetch } = await import('../ai/providers.ts');
      setFetch(null);
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // Windows sometimes holds the file briefly; a stray temp dir is harmless.
      }
    },
  };
}

// ------------------------------------------------------------ model double

export interface ScriptedStep {
  /** Text the model "says". */
  text?: string;
  /** Tool calls the model makes on this step. */
  calls?: Array<{ name: string; args: Record<string, unknown> }>;
}

export interface ModelDouble {
  /** Queue a scripted sequence of model responses for the next chat turn. */
  script: (steps: ScriptedStep[]) => void;
  /** Make the next call fail like a rejected API key would. */
  failNext: (status?: number, message?: string) => void;
  /** Every request body the agent sent, for asserting on prompt contents. */
  requests: Array<Record<string, unknown>>;
  reset: () => void;
}

/**
 * Replaces `fetch` inside the provider layer with a scripted Gemini-shaped
 * responder. This lets the tests exercise the real agent loop — multi-step tool
 * calls, memory writes, contradiction handling — with no API key and no network.
 */
export async function installModelDouble(): Promise<ModelDouble> {
  const { setFetch } = await import('../ai/providers.ts');

  let queue: ScriptedStep[] = [];
  let pendingFailure: { status: number; message: string } | null = null;
  const requests: Array<Record<string, unknown>> = [];

  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    requests.push(body);

    if (pendingFailure) {
      const failure = pendingFailure;
      pendingFailure = null;
      return new Response(JSON.stringify({ error: { message: failure.message } }), {
        status: failure.status,
        headers: { 'content-type': 'application/json' },
      });
    }

    const step = queue.shift() ?? { text: 'Done.' };
    const parts: Array<Record<string, unknown>> = [];

    if (step.text) parts.push({ text: step.text });
    for (const call of step.calls ?? []) {
      parts.push({ functionCall: { name: call.name, args: call.args } });
    }
    if (parts.length === 0) parts.push({ text: '' });

    return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  setFetch(fakeFetch);

  return {
    script: (steps) => {
      queue = [...steps];
    },
    failNext: (status = 400, message = 'API key not valid. Please pass a valid API key.') => {
      pendingFailure = { status, message };
    },
    requests,
    reset: () => {
      queue = [];
      pendingFailure = null;
      requests.length = 0;
    },
  };
}

/** A tiny fetch wrapper that remembers cookies, so sessions behave like a browser. */
export class Client {
  private cookies = new Map<string, string>();
  private base: string;

  constructor(base: string) {
    this.base = base;
  }

  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }

  private absorb(response: Response): void {
    const raw = response.headers.getSetCookie?.() ?? [];
    for (const entry of raw) {
      const [pair] = entry.split(';');
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const key = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '') this.cookies.delete(key);
      else this.cookies.set(key, value);
    }
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    options: { raw?: Buffer; contentType?: string } = {},
  ): Promise<{ status: number; data: any }> {
    const headers: Record<string, string> = {};
    const cookie = this.cookieHeader();
    if (cookie) headers.cookie = cookie;

    let payload: string | Uint8Array | undefined;
    if (options.raw) {
      headers['content-type'] = options.contentType ?? 'application/octet-stream';
      payload = new Uint8Array(options.raw);
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    // The real fetch, not the mocked one — the double only replaces the
    // provider layer's fetch, and this needs to reach the test server.
    const response = await globalThis.fetch(`${this.base}${path}`, {
      method,
      headers,
      body: payload,
    });
    this.absorb(response);

    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: response.status, data };
  }

  get(path: string) { return this.request('GET', path); }
  post(path: string, body?: unknown) { return this.request('POST', path, body); }
  patch(path: string, body?: unknown) { return this.request('PATCH', path, body); }
  delete(path: string) { return this.request('DELETE', path); }

  upload(bytes: Buffer, contentType: string) {
    return this.request('POST', '/api/uploads', undefined, { raw: bytes, contentType });
  }
}

/** A minimal valid 1x1 PNG, for exercising the upload path. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export async function signUp(
  client: Client,
  email = `user-${Math.random().toString(36).slice(2, 10)}@example.com`,
): Promise<string> {
  const response = await client.post('/api/auth/signup', {
    email,
    password: 'correct horse battery staple',
    name: 'Test Person',
  });
  if (response.status !== 200) {
    throw new Error(`Signup failed: ${JSON.stringify(response.data)}`);
  }
  return email;
}
