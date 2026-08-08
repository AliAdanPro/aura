import type {
  ChatMessage, ChatSummary, Memory, MemoryOp, MemoryStats, Status, User,
} from './types.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  raw?: { bytes: ArrayBuffer; contentType: string },
): Promise<T> {
  const headers: Record<string, string> = {};
  let payload: BodyInit | undefined;

  if (raw) {
    headers['content-type'] = raw.contentType;
    payload = raw.bytes;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const response = await fetch(path, {
    method,
    headers,
    body: payload,
    credentials: 'same-origin',
  });

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${response.status})`;
    throw new ApiError(response.status, message);
  }

  return data as T;
}

const get = <T,>(path: string) => request<T>('GET', path);
const post = <T,>(path: string, body?: unknown) => request<T>('POST', path, body);
const patch = <T,>(path: string, body?: unknown) => request<T>('PATCH', path, body);
const del = <T,>(path: string) => request<T>('DELETE', path);

export interface ChatReply {
  conversationId: string;
  reply: string;
  memoryOps: MemoryOp[];
  referencedMemories: Memory[];
  provider: string;
  model: string;
}

export const api = {
  // ------------------------------------------------------------------- auth
  me: () => get<{ user: User | null; aiConfigured: boolean; aiProvider: string }>('/api/auth/me'),
  signup: (email: string, password: string, name: string) =>
    post<{ user: User }>('/api/auth/signup', { email, password, name }),
  login: (email: string, password: string) =>
    post<{ user: User }>('/api/auth/login', { email, password }),
  logout: () => post<{ ok: true }>('/api/auth/logout'),
  requestReset: (email: string) =>
    post<{ ok: true; devToken?: string }>('/api/auth/request-reset', { email }),
  resetPassword: (token: string, newPassword: string) =>
    post<{ ok: true }>('/api/auth/reset-password', { token, newPassword }),
  changePassword: (currentPassword: string, newPassword: string) =>
    post<{ ok: true }>('/api/auth/change-password', { currentPassword, newPassword }),

  // ------------------------------------------------------------------- chat
  status: () => get<Status>('/api/status'),
  chat: (body: { message?: string; conversationId?: string; photoIds?: string[] }) =>
    post<ChatReply>('/api/chat', body),
  chats: () => get<{ chats: ChatSummary[] }>('/api/chats'),
  chatById: (id: string) =>
    get<{
      chat: { id: string; title: string };
      messages: ChatMessage[];
      referencedMemories: Memory[];
    }>(`/api/chats/${id}`),
  deleteChat: (id: string) => del<{ ok: true }>(`/api/chats/${id}`),

  // --------------------------------------------------------------- memories
  memories: (params: { kind?: string; search?: string; archived?: boolean } = {}) => {
    const query = new URLSearchParams();
    if (params.kind) query.set('kind', params.kind);
    if (params.search) query.set('search', params.search);
    if (params.archived) query.set('archived', 'true');
    const suffix = query.toString() ? `?${query}` : '';
    return get<{ memories: Memory[]; stats: MemoryStats }>(`/api/memories${suffix}`);
  },
  createMemory: (body: Record<string, unknown>) => post<{ memory: Memory }>('/api/memories', body),
  updateMemory: (id: string, body: Record<string, unknown>) =>
    patch<{ memory: Memory }>(`/api/memories/${id}`, body),
  archiveMemory: (id: string) => post<{ memory: Memory }>(`/api/memories/${id}/archive`),
  restoreMemory: (id: string) => post<{ memory: Memory }>(`/api/memories/${id}/restore`),
  deleteMemory: (id: string) => del<{ ok: true }>(`/api/memories/${id}`),

  saveAiKey: (provider: 'gemini' | 'anthropic' | 'openai', key: string) =>
    post<{ ok: true; provider: string; model: string }>('/api/settings/ai-key', { provider, key }),

  // ----------------------------------------------------------------- photos
  upload: (bytes: ArrayBuffer, contentType: string) =>
    request<{ photoId: string; fileId: string; url: string }>(
      'POST', '/api/uploads', undefined, { bytes, contentType },
    ),

  exportAll: () => get<Record<string, unknown>>('/api/export'),
};
