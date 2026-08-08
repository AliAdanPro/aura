import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppProvider } from './state/app.tsx';
import { useAuth } from './state/context.ts';
import { Layout } from './components/Layout.tsx';
import { Loading } from './components/ui.tsx';
import { ForgotPage, LoginPage, ResetPage, SignupPage } from './pages/Auth.tsx';
import { ChatPage } from './pages/Chat.tsx';
import { MemoriesPage } from './pages/Memories.tsx';
import { SettingsPage } from './pages/Settings.tsx';

function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loading label="Signing you in" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;

  return <Layout />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot" element={<ForgotPage />} />
          <Route path="/reset" element={<ResetPage />} />

          <Route element={<RequireAuth />}>
            <Route path="/" element={<ChatPage />} />
            <Route path="/memories" element={<MemoriesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
