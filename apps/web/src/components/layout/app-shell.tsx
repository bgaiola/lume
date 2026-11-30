import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { LogOut } from 'lucide-react';
import { type ReactNode } from 'react';

import { LumeMark } from '@/components/ui/lume-mark';
import { useAuthStore } from '@/stores/auth-store';

export function AppShell({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const clear = useAuthStore((s) => s.clear);
  const cache = useQueryClient();
  const navigate = useNavigate();
  const desktop = '__TAURI_INTERNALS__' in window || 'lumeDesktop' in window;
  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <nav
            aria-label="Navegación principal"
            className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 py-2 sm:gap-8"
          >
            <Link className="wordmark" to="/dashboard" aria-label="Lume, sesiones">
              <LumeMark />
              Lume
            </Link>
            <Link className="text-sm font-medium hover:underline" to="/dashboard">
              Sesiones
            </Link>
            {desktop && (
              <a className="text-sm underline" href="/support/index.html">
                Recibir asistencia
              </a>
            )}
          </nav>
          {user && (
            <div className="flex min-w-0 items-center gap-3">
              <span className="hidden max-w-64 truncate text-sm text-ink-secondary sm:block">
                {user.name || user.email}
              </span>
              <button
                className="flex min-h-11 min-w-11 items-center justify-center gap-2 text-sm"
                aria-label="Cerrar sesión"
                onClick={() => {
                  clear();
                  cache.clear();
                  void navigate({ to: '/login' });
                }}
              >
                <LogOut size={17} aria-hidden />
                <span className="hidden sm:inline">Salir</span>
              </button>
            </div>
          )}
        </div>
      </header>
      <main className="frame py-6 md:py-10">{children}</main>
    </>
  );
}
