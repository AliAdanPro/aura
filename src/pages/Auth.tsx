import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.ts';
import { errorMessage, useAuth, useToast } from '../state/context.ts';
import { ErrorNote, Spinner } from '../components/ui.tsx';

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-7 text-center">
          <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-gradient-to-br from-brass-400 to-brass-600 text-xl font-black text-ink-950">
            A
          </div>
          <h1 className="text-xl font-bold tracking-tight text-slate-50">{title}</h1>
          <p className="mt-1.5 text-sm text-slate-500">{subtitle}</p>
        </div>
        <div className="card p-6">{children}</div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { user, login, loading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!loading && user) return <Navigate to="/" replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login(email, password);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Welcome back" subtitle="Your wardrobe, exactly as you left it.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input
            id="email" type="email" required autoComplete="email" className="field"
            value={email} onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input
            id="password" type="password" required autoComplete="current-password" className="field"
            value={password} onChange={(event) => setPassword(event.target.value)}
          />
        </div>

        <ErrorNote message={error} />

        <button type="submit" disabled={busy} className="btn btn-primary w-full">
          {busy && <Spinner />}
          Sign in
        </button>
      </form>

      <div className="mt-5 flex items-center justify-between text-xs text-slate-500">
        <Link to="/forgot" className="transition hover:text-slate-300">Forgot password?</Link>
        <Link to="/signup" className="text-brass-500 transition hover:text-brass-400">Create account</Link>
      </div>
    </Shell>
  );
}

export function SignupPage() {
  const { user, signup, loading } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!loading && user) return <Navigate to="/" replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await signup(email, password, name);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Create your wardrobe" subtitle="Everything you add is remembered permanently.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="name">Name</label>
          <input
            id="name" className="field" autoComplete="name"
            value={name} onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input
            id="email" type="email" required autoComplete="email" className="field"
            value={email} onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input
            id="password" type="password" required minLength={8} autoComplete="new-password" className="field"
            value={password} onChange={(event) => setPassword(event.target.value)}
          />
          <p className="mt-1.5 text-xs text-slate-600">At least 8 characters.</p>
        </div>

        <ErrorNote message={error} />

        <button type="submit" disabled={busy} className="btn btn-primary w-full">
          {busy && <Spinner />}
          Create account
        </button>
      </form>

      <p className="mt-5 text-center text-xs text-slate-500">
        Already have an account?{' '}
        <Link to="/login" className="text-brass-500 transition hover:text-brass-400">Sign in</Link>
      </p>
    </Shell>
  );
}

export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [devToken, setDevToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result = await api.requestReset(email);
      setSent(true);
      if (result.devToken) setDevToken(result.devToken);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Reset your password" subtitle="We'll issue a one-hour reset link.">
      {sent ? (
        <div className="space-y-4 text-sm text-slate-400">
          <p>
            If an account exists for <strong className="text-slate-200">{email}</strong>, a reset
            link has been issued.
          </p>

          {devToken && (
            <div className="rounded-lg border border-brass-600/40 bg-brass-500/8 p-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-brass-400">
                Development mode
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                No mail provider is configured, so the token is shown here instead of emailed.
              </p>
              <Link
                to={`/reset?token=${encodeURIComponent(devToken)}`}
                className="btn btn-primary mt-3 w-full"
              >
                Continue to reset
              </Link>
            </div>
          )}

          <Link to="/login" className="btn btn-ghost w-full">Back to sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input
              id="email" type="email" required className="field"
              value={email} onChange={(event) => setEmail(event.target.value)}
            />
          </div>

          <ErrorNote message={error} />

          <button type="submit" disabled={busy} className="btn btn-primary w-full">
            {busy && <Spinner />}
            Send reset link
          </button>
          <Link to="/login" className="block text-center text-xs text-slate-500 hover:text-slate-300">
            Back to sign in
          </Link>
        </form>
      )}
    </Shell>
  );
}

export function ResetPage() {
  const navigate = useNavigate();
  const { push } = useToast();
  const [token, setToken] = useState(
    () => new URLSearchParams(window.location.search).get('token') ?? '',
  );
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.resetPassword(token, password);
      push('Password updated. Sign in with your new password.', 'ok');
      navigate('/login');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Choose a new password" subtitle="This signs you out everywhere else.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="token">Reset token</label>
          <input
            id="token" required className="field font-mono text-xs"
            value={token} onChange={(event) => setToken(event.target.value)}
          />
        </div>
        <div>
          <label className="label" htmlFor="password">New password</label>
          <input
            id="password" type="password" required minLength={8} className="field"
            autoComplete="new-password"
            value={password} onChange={(event) => setPassword(event.target.value)}
          />
        </div>

        <ErrorNote message={error} />

        <button type="submit" disabled={busy} className="btn btn-primary w-full">
          {busy && <Spinner />}
          Update password
        </button>
      </form>
    </Shell>
  );
}
