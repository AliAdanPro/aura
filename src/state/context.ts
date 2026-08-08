import { createContext, useContext } from 'react';
import { ApiError } from '../lib/api.ts';
import type { User } from '../lib/types.ts';

/**
 * Contexts and hooks live here, apart from the provider component.
 *
 * Vite's fast refresh only hot-swaps a module that exports components and
 * nothing else — mixing hooks in with `AppProvider` forces a full page reload
 * on every edit, which is miserable while working on the chat.
 */

export interface Toast {
  id: number;
  message: string;
  tone: 'ok' | 'error' | 'info';
}

export interface ToastApi {
  toasts: Toast[];
  push: (message: string, tone?: Toast['tone']) => void;
  dismiss: (id: number) => void;
}

export const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside <AppProvider>');
  return context;
}

export interface AuthApi {
  user: User | null;
  loading: boolean;
  aiConfigured: boolean;
  aiProvider: string;
  memoryCount: number;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Re-reads the AI connection state and memory count after a change. */
  refreshStatus: () => Promise<void>;
}

export const AuthContext = createContext<AuthApi | null>(null);

export function useAuth(): AuthApi {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AppProvider>');
  return context;
}

/** Turns any thrown value into something worth showing a person. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}
