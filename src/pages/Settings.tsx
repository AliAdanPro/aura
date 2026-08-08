import { useEffect, useState } from 'react';
import { CheckCircle2, Download, ExternalLink, KeyRound, LogOut, XCircle } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { Status } from '../lib/types.ts';
import { errorMessage, useAuth, useToast } from '../state/context.ts';
import { Loading, Spinner } from '../components/ui.tsx';

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brass-500/15 text-sm font-bold text-brass-400">
        {n}
      </span>
      <div className="min-w-0 flex-1 pb-1">
        <h3 className="text-sm font-medium text-slate-100">{title}</h3>
        <div className="mt-1 text-sm leading-relaxed text-slate-400">{children}</div>
      </div>
    </li>
  );
}

export function SettingsPage() {
  const { user, logout, refreshStatus } = useAuth();
  const { push } = useToast();

  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);

  const [keyInput, setKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changing, setChanging] = useState(false);

  const load = async () => {
    try {
      setStatus(await api.status());
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const saveKey = async () => {
    setSavingKey(true);
    setKeyError('');
    try {
      await api.saveAiKey('gemini', keyInput);
      setKeyInput('');
      await load();
      await refreshStatus();
      push('Connected. Go and talk to it.', 'ok');
    } catch (caught) {
      setKeyError(errorMessage(caught));
    } finally {
      setSavingKey(false);
    }
  };

  const exportAll = async () => {
    try {
      const data = await api.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `aura-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      push('Backup downloaded.', 'ok');
    } catch (caught) {
      push(errorMessage(caught), 'error');
    }
  };

  if (loading) return <Loading label="Loading settings" />;

  const configured = status?.aiConfigured ?? false;

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-50">Settings</h1>
        <p className="mt-1 text-sm text-slate-500">AI connection, backups and your account.</p>
      </header>

      <section className="card p-4">
        <div className="flex items-center gap-2.5">
          {configured ? (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
          ) : (
            <XCircle className="h-5 w-5 shrink-0 text-amber-400" />
          )}
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              {configured ? 'AI is connected' : 'AI is not connected yet'}
            </h2>
            <p className="text-xs text-slate-500">
              {configured
                ? `Using ${status?.provider} · ${status?.model}`
                : 'The chat cannot run until you connect it. It is free.'}
            </p>
          </div>
        </div>
      </section>

      {!configured && (
        <section className="card p-5">
          <h2 className="text-base font-semibold text-slate-100">Connect the AI — 2 minutes, free</h2>
          <p className="mt-1 text-sm text-slate-500">
            Google gives Gemini away free. No card needed, no charge. Three steps.
          </p>

          <ol className="mt-5 space-y-5">
            <Step n={1} title="Open this link, sign in with any Google account">
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer noopener"
                className="btn btn-ghost mt-1.5 inline-flex"
              >
                Open Google AI Studio
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </Step>

            <Step n={2} title='Click "Create API key"'>
              Copy the long code it gives you — all of it.
            </Step>

            <Step n={3} title="Paste it in here">
              <div className="mt-2 space-y-2">
                <input
                  type="password"
                  className="field font-mono text-xs"
                  placeholder="Paste your key here"
                  value={keyInput}
                  onChange={(event) => setKeyInput(event.target.value.trim())}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && keyInput.length >= 10) void saveKey();
                  }}
                  aria-label="Paste your API key"
                />
                <button
                  onClick={() => void saveKey()}
                  disabled={savingKey || keyInput.length < 10}
                  className="btn btn-primary w-full"
                >
                  {savingKey ? <Spinner /> : <KeyRound className="h-4 w-4" />}
                  {savingKey ? 'Checking it works…' : 'Connect'}
                </button>

                {keyError && (
                  <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-300">
                    {keyError}
                  </p>
                )}

                <p className="text-xs leading-relaxed text-slate-600">
                  It's saved on this computer only, and checked straight away so you know it works.
                </p>
              </div>
            </Step>
          </ol>
        </section>
      )}

      {configured && (
        <section className="card p-4">
          <h2 className="mb-2 text-sm font-semibold text-slate-200">Replace the AI key</h2>
          <div className="flex gap-2">
            <input
              type="password"
              className="field flex-1 font-mono text-xs"
              placeholder="Paste a new key to replace the current one"
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value.trim())}
              aria-label="Replace API key"
            />
            <button
              onClick={() => void saveKey()}
              disabled={savingKey || keyInput.length < 10}
              className="btn btn-ghost"
            >
              {savingKey ? <Spinner /> : 'Save'}
            </button>
          </div>
          {keyError && <p className="mt-2 text-xs text-red-300">{keyError}</p>}
        </section>
      )}

      <section className="card p-4">
        <h2 className="mb-1 text-sm font-semibold text-slate-200">Your memories</h2>
        {status?.memories ? (
          <p className="text-sm leading-relaxed text-slate-400">
            {status.memories.total} active {status.memories.total === 1 ? 'memory' : 'memories'}
            {status.memories.archived > 0 && `, ${status.memories.archived} archived`}. All of it is
            sent to the AI on every message, so nothing gets forgotten.
          </p>
        ) : (
          <p className="text-sm text-slate-500">Nothing stored yet.</p>
        )}

        <button onClick={exportAll} className="btn btn-ghost mt-3 w-full">
          <Download className="h-4 w-4" />
          Download a backup
        </button>
        <p className="mt-2 text-xs leading-relaxed text-slate-600">
          Saves everything as one file. Keep a copy somewhere safe — this is your data and it's
          yours to take anywhere.
        </p>
      </section>

      <section className="card space-y-4 p-4">
        <h2 className="text-sm font-semibold text-slate-200">Account</h2>

        <div className="rounded-lg border border-ink-700 bg-ink-900/60 px-3 py-2.5">
          <p className="text-sm text-slate-300">{user?.email}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="currentPassword">Current password</label>
            <input
              id="currentPassword" type="password" className="field" autoComplete="current-password"
              value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="newPassword">New password</label>
            <input
              id="newPassword" type="password" className="field" autoComplete="new-password"
              value={newPassword} onChange={(event) => setNewPassword(event.target.value)}
            />
          </div>
        </div>

        <button
          onClick={async () => {
            setChanging(true);
            try {
              await api.changePassword(currentPassword, newPassword);
              setCurrentPassword('');
              setNewPassword('');
              push('Password changed. Other devices signed out.', 'ok');
            } catch (caught) {
              push(errorMessage(caught), 'error');
            } finally {
              setChanging(false);
            }
          }}
          disabled={changing || !currentPassword || newPassword.length < 8}
          className="btn btn-ghost w-full"
        >
          {changing ? <Spinner /> : <KeyRound className="h-4 w-4" />}
          Change password
        </button>

        <button onClick={() => void logout()} className="btn btn-ghost w-full">
          <LogOut className="h-4 w-4" />
          Sign out
        </button>
      </section>
    </div>
  );
}
