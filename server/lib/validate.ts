import { badRequest } from '../http/http.ts';

export function asRecord(value: unknown, label = 'body'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest(`Expected ${label} to be an object`);
  }
  return value as Record<string, unknown>;
}

export function str(
  source: Record<string, unknown>,
  key: string,
  options: { required?: boolean; max?: number; fallback?: string; trim?: boolean } = {},
): string {
  const { required = false, max = 2000, fallback = '', trim = true } = options;
  const raw = source[key];

  if (raw === undefined || raw === null || raw === '') {
    if (required) throw badRequest(`"${key}" is required`);
    return fallback;
  }
  if (typeof raw !== 'string') throw badRequest(`"${key}" must be text`);

  const value = trim ? raw.trim() : raw;
  if (value.length > max) throw badRequest(`"${key}" must be ${max} characters or fewer`);
  if (required && value === '') throw badRequest(`"${key}" is required`);
  return value;
}

export function optionalNumber(
  source: Record<string, unknown>,
  key: string,
  options: { min?: number; max?: number } = {},
): number | null {
  const raw = source[key];
  if (raw === undefined || raw === null || raw === '') return null;

  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value)) throw badRequest(`"${key}" must be a number`);
  if (options.min !== undefined && value < options.min) {
    throw badRequest(`"${key}" must be at least ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw badRequest(`"${key}" must be at most ${options.max}`);
  }
  return value;
}

export function intInRange(
  source: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const value = optionalNumber(source, key, { min, max });
  if (value === null) return fallback;
  return Math.round(value);
}

export function strArray(
  source: Record<string, unknown>,
  key: string,
  options: { max?: number; itemMax?: number } = {},
): string[] {
  const { max = 60, itemMax = 120 } = options;
  const raw = source[key];
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw badRequest(`"${key}" must be a list`);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw.slice(0, max)) {
    if (typeof entry !== 'string') continue;
    const value = entry.trim().slice(0, itemMax);
    const dedupeKey = value.toLowerCase();
    if (value && !seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      out.push(value);
    }
  }
  return out;
}

export function oneOf<T extends string>(
  source: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = source[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = String(raw).toLowerCase().trim();
  const match = allowed.find((option) => option.toLowerCase() === value);
  if (!match) throw badRequest(`"${key}" must be one of: ${allowed.join(', ')}`);
  return match;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function email(source: Record<string, unknown>, key = 'email'): string {
  const value = str(source, key, { required: true, max: 254 }).toLowerCase();
  if (!EMAIL_PATTERN.test(value)) throw badRequest('Enter a valid email address');
  return value;
}

export function password(source: Record<string, unknown>, key = 'password'): string {
  const raw = source[key];
  if (typeof raw !== 'string' || raw.length < 8) {
    throw badRequest('Password must be at least 8 characters');
  }
  if (raw.length > 200) throw badRequest('Password must be 200 characters or fewer');
  return raw;
}

/** Accepts `YYYY-MM-DD`, returning null for blanks so columns stay nullable. */
export function isoDate(source: Record<string, unknown>, key: string): string | null {
  const raw = str(source, key, { max: 40 });
  if (!raw) return null;
  const value = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw badRequest(`"${key}" must be a YYYY-MM-DD date`);
  if (Number.isNaN(Date.parse(value))) throw badRequest(`"${key}" is not a real date`);
  return value;
}

const HEX_PATTERN = /^#[0-9a-f]{6}$/i;

export interface ColorInput {
  hex: string;
  name: string;
}

export function colorList(source: Record<string, unknown>, key = 'colors'): ColorInput[] {
  const raw = source[key];
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw badRequest('"colors" must be a list');

  const out: ColorInput[] = [];
  for (const entry of raw.slice(0, 8)) {
    if (typeof entry === 'string') {
      if (HEX_PATTERN.test(entry)) out.push({ hex: entry.toLowerCase(), name: '' });
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const hex = typeof record.hex === 'string' ? record.hex.trim().toLowerCase() : '';
    if (!HEX_PATTERN.test(hex)) continue;
    const name = typeof record.name === 'string' ? record.name.trim().slice(0, 40) : '';
    out.push({ hex, name });
  }
  return out;
}
