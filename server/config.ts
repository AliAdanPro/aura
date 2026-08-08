import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, '..');

/**
 * Minimal .env loader. We deliberately avoid `dotenv` — the format we need is
 * KEY=value with optional quotes and # comments, which is a dozen lines.
 * Real environment variables always win over the file.
 */
function loadEnvFile(path: string): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(join(ROOT, '.env'));

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const dataDir = process.env.AURA_DATA_DIR ?? join(ROOT, 'data');
const uploadsDir = join(dataDir, 'uploads');
mkdirSync(uploadsDir, { recursive: true });

/**
 * The session-signing secret. In development we persist a generated secret to
 * disk so restarting the server doesn't log you out; in production a missing
 * secret is a hard error rather than a silent downgrade.
 */
function resolveSecret(): string {
  const fromEnv = process.env.AURA_SECRET;
  if (fromEnv && fromEnv.length >= 16) return fromEnv;

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    throw new Error(
      'AURA_SECRET must be set (32+ random characters) when NODE_ENV=production.',
    );
  }

  const secretFile = join(dataDir, '.dev-secret');
  if (existsSync(secretFile)) return readFileSync(secretFile, 'utf8').trim();

  const generated = randomBytes(32).toString('hex');
  writeFileSync(secretFile, generated, 'utf8');
  return generated;
}

/**
 * Keys saved from inside the app live here rather than in `.env`.
 *
 * Three reasons: the dev server restarts whenever `.env` changes (which would
 * kill the very request that saved the key), this file sits inside `data/` so
 * it is covered by backups, and hand-edited `.env` files stay untouched.
 *
 * An environment variable always wins over this file.
 */
const settingsPath = join(dataDir, 'settings.json');

interface SavedSettings {
  geminiKey?: string;
  anthropicKey?: string;
  openaiKey?: string;
  provider?: string;
}

function readSavedSettings(): SavedSettings {
  if (!existsSync(settingsPath)) return {};
  try {
    return JSON.parse(readFileSync(settingsPath, 'utf8')) as SavedSettings;
  } catch {
    return {};
  }
}

const saved = readSavedSettings();

export type AiProvider = 'gemini' | 'anthropic' | 'openai' | 'none';

/**
 * Gemini is checked first: its free tier is what keeps this project free to
 * run, so if someone has set several keys that's the one we default to.
 */
function resolveProvider(): AiProvider {
  const explicit = (process.env.AI_PROVIDER ?? '').toLowerCase();
  if (explicit === 'gemini' || explicit === 'anthropic' || explicit === 'openai') return explicit;
  if (explicit === 'none') return 'none';

  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || saved.geminiKey) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY || saved.anthropicKey) return 'anthropic';
  if (process.env.OPENAI_API_KEY || saved.openaiKey) return 'openai';
  return 'none';
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? '127.0.0.1',
  isProduction: process.env.NODE_ENV === 'production',
  dataDir,
  uploadsDir,
  dbPath: process.env.AURA_DB_PATH ?? join(dataDir, 'aura.db'),
  db: {
    /**
     * Set both to store data in Turso (free hosted SQLite) instead of a local
     * file. This is what lets the app run on a host with no permanent disk,
     * so your memories survive the server being replaced.
     */
    url: process.env.TURSO_DATABASE_URL ?? '',
    authToken: process.env.TURSO_AUTH_TOKEN ?? '',
  },
  webDist: join(ROOT, 'dist'),
  secret: resolveSecret(),
  sessionDays: Number(process.env.AURA_SESSION_DAYS ?? 60),
  allowSignup: bool(process.env.AURA_ALLOW_SIGNUP, true),
  maxUploadBytes: Number(process.env.AURA_MAX_UPLOAD_BYTES ?? 8 * 1024 * 1024),
  ai: {
    provider: resolveProvider(),
    geminiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? saved.geminiKey ?? '',
    geminiModel: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
    anthropicKey: process.env.ANTHROPIC_API_KEY ?? saved.anthropicKey ?? '',
    anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5',
    openaiKey: process.env.OPENAI_API_KEY ?? saved.openaiKey ?? '',
    openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4.1-mini',
    maxOutputTokens: Number(process.env.AI_MAX_OUTPUT_TOKENS ?? 2000),
  },
};

export function aiIsConfigured(): boolean {
  return config.ai.provider !== 'none';
}

export type AiKeyProvider = 'gemini' | 'anthropic' | 'openai';

/**
 * Applies a key to the running process only, without writing anything.
 *
 * Callers verify the key with a real request *before* persisting it. Saving
 * first and rolling back on failure was the earlier design, and it left a bad
 * key on disk — so the app came back after a restart believing it was
 * configured while every message failed.
 */
export function applyAiKey(provider: AiKeyProvider, key: string): () => void {
  const previous = { ...config.ai };

  if (provider === 'gemini') config.ai.geminiKey = key;
  if (provider === 'anthropic') config.ai.anthropicKey = key;
  if (provider === 'openai') config.ai.openaiKey = key;
  config.ai.provider = provider;

  return () => Object.assign(config.ai, previous);
}

/** Writes a verified key to disk so it survives a restart. */
export function persistAiKey(provider: AiKeyProvider, key: string): void {
  const current = readSavedSettings();
  const field = ({ gemini: 'geminiKey', anthropic: 'anthropicKey', openai: 'openaiKey' } as const)[
    provider
  ];

  writeFileSync(
    settingsPath,
    JSON.stringify({ ...current, [field]: key, provider }, null, 2),
    'utf8',
  );
}

export function activeModel(): string {
  const models: Record<string, string> = {
    gemini: config.ai.geminiModel,
    anthropic: config.ai.anthropicModel,
    openai: config.ai.openaiModel,
  };
  return models[config.ai.provider] ?? '';
}
