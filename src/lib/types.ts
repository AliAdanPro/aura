export const KINDS = ['item', 'preference', 'body', 'lifestyle', 'goal', 'event', 'note'] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_LABELS: Record<Kind, string> = {
  item: 'Things you own',
  preference: 'Preferences',
  body: 'Body & sizing',
  lifestyle: 'Lifestyle',
  goal: 'Goals',
  event: 'Events',
  note: 'Notes',
};

/** Short form, for chips where space is tight. */
export const KIND_SHORT: Record<Kind, string> = {
  item: 'Item',
  preference: 'Preference',
  body: 'Body',
  lifestyle: 'Lifestyle',
  goal: 'Goal',
  event: 'Event',
  note: 'Note',
};

export interface MemoryPhoto {
  id: string;
  url: string;
  thumbUrl: string;
}

export interface Memory {
  id: string;
  kind: Kind;
  title: string;
  body: string;
  attrs: Record<string, unknown>;
  pinned: boolean;
  archived: boolean;
  source: string;
  createdAt: string;
  updatedAt: string;
  photos: MemoryPhoto[];
}

export interface MemoryOp {
  op: 'remember' | 'update' | 'forget';
  id: string;
  kind: string;
  title: string;
}

export interface ChatMessage {
  id: string;
  role: string;
  content: string;
  memoryOps: MemoryOp[];
  photoIds: string[];
  createdAt: string;
}

export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface MemoryStats {
  total: number;
  byKind: Record<string, number>;
  archived: number;
}

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Status {
  aiConfigured: boolean;
  provider: string;
  model: string;
  memories: MemoryStats | null;
}
