import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api.ts';
import type { User } from '../lib/types.ts';
import {
  AuthContext, ToastContext, type AuthApi, type Toast, type ToastApi,
} from './context.ts';

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [aiProvider, setAiProvider] = useState('none');
  const [memoryCount, setMemoryCount] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (message: string, tone: Toast['tone'] = 'info') => {
      const id = nextId.current++;
      setToasts((current) => [...current, { id, message, tone }]);
      window.setTimeout(() => dismiss(id), tone === 'error' ? 7000 : 3800);
    },
    [dismiss],
  );

  const refreshStatus = useCallback(async () => {
    try {
      const status = await api.status();
      setAiConfigured(status.aiConfigured);
      setAiProvider(status.provider);
      setMemoryCount(status.memories?.total ?? 0);
    } catch {
      // Status is advisory; a failure here shouldn't block the app.
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const result = await api.me();
      setUser(result.user);
      setAiConfigured(result.aiConfigured);
      setAiProvider(result.aiProvider);
      if (result.user) await refreshStatus();
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [refreshStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await api.login(email, password);
      setUser(result.user);
      await refresh();
    },
    [refresh],
  );

  const signup = useCallback(
    async (email: string, password: string, name: string) => {
      const result = await api.signup(email, password, name);
      setUser(result.user);
      await refresh();
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
      setMemoryCount(0);
    }
  }, []);

  const authValue = useMemo<AuthApi>(
    () => ({
      user, loading, aiConfigured, aiProvider, memoryCount,
      login, signup, logout, refresh, refreshStatus,
    }),
    [
      user, loading, aiConfigured, aiProvider, memoryCount,
      login, signup, logout, refresh, refreshStatus,
    ],
  );

  const toastValue = useMemo<ToastApi>(() => ({ toasts, push, dismiss }), [toasts, push, dismiss]);

  return (
    <AuthContext.Provider value={authValue}>
      <ToastContext.Provider value={toastValue}>{children}</ToastContext.Provider>
    </AuthContext.Provider>
  );
}
