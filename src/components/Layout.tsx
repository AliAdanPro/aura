import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Brain, LogOut, MessageSquare, Settings } from 'lucide-react';
import { useAuth } from '../state/context.ts';
import { Toasts } from './ui.tsx';

const NAV = [
  { to: '/', label: 'Chat', icon: MessageSquare, end: true },
  { to: '/memories', label: 'Memories', icon: Brain, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
];

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <div className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-brass-400 to-brass-600 text-sm font-black text-ink-950">
        A
      </div>
      <div className="leading-tight">
        <p className="text-sm font-bold tracking-tight text-slate-100">Aura</p>
        <p className="text-[0.65rem] uppercase tracking-[0.16em] text-slate-600">Never forgets</p>
      </div>
    </div>
  );
}

export function Layout() {
  const { user, logout, aiConfigured, memoryCount } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="flex min-h-dvh">
      {/* Desktop rail */}
      <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col border-r border-ink-800 bg-ink-900/60 px-3 py-5 lg:flex">
        <div className="px-2">
          <Brand />
        </div>

        <nav className="mt-7 flex flex-1 flex-col gap-1">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  isActive
                    ? 'bg-brass-500/12 text-brass-400'
                    : 'text-slate-400 hover:bg-ink-800 hover:text-slate-100'
                }`
              }
            >
              <Icon className="h-4 w-4" aria-hidden />
              {label}
              {label === 'Memories' && memoryCount > 0 && (
                <span className="ml-auto text-xs text-slate-600">{memoryCount}</span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-2.5">
          <p className="truncate text-xs font-medium text-slate-300">{user?.name || user?.email}</p>
          <p className="mt-0.5 text-[0.65rem] text-slate-600">
            {aiConfigured ? 'AI connected' : 'AI not set up'}
          </p>
          <button
            onClick={handleLogout}
            className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 transition hover:text-slate-300"
          >
            <LogOut className="h-3 w-3" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Mobile header */}
      <header className="fixed inset-x-0 top-0 z-30 flex items-center justify-between border-b border-ink-800 bg-ink-950/90 px-4 py-3 backdrop-blur lg:hidden">
        <Brand />
        {!aiConfigured && (
          <NavLink to="/settings" className="text-xs font-medium text-amber-400">
            Set up AI
          </NavLink>
        )}
      </header>

      <main className="min-w-0 flex-1 px-4 pb-24 pt-20 sm:px-6 lg:px-8 lg:pb-8 lg:pt-8">
        <div className="mx-auto max-w-4xl">
          <Outlet />
        </div>
      </main>

      {/* Mobile tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 flex items-stretch justify-around border-t border-ink-800 bg-ink-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[0.65rem] font-medium transition ${
                isActive ? 'text-brass-400' : 'text-slate-500'
              }`
            }
          >
            <Icon className="h-4 w-4" aria-hidden />
            {label}
          </NavLink>
        ))}
      </nav>

      <Toasts />
    </div>
  );
}
