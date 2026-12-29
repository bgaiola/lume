import { LumeMark, t } from '@lume/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { LogOut } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

import { signOut } from '@/lib/account';
import { useAuthStore } from '@/stores/auth-store';

const desktop = '__TAURI_INTERNALS__' in window || 'lumeDesktop' in window;

/** The panel's pages. The room of a session has its own. */
export function AppShell({ children }: { children: ReactNode }): JSX.Element {
  const user = useAuthStore((state) => state.user);
  const cache = useQueryClient();
  const navigate = useNavigate();
  const here = useRouterState({ select: ({ location }) => location.pathname });
  const leaving = useRef(false);

  // Somebody closed this sign-in from elsewhere, or took them out of the company.
  useEffect(() => {
    if (!user) {
      cache.clear();
      void navigate({ to: '/login', search: leaving.current ? {} : { next: here } });
    }
  }, [user, here, cache, navigate]);

  return (
    <>
      <header className="masthead no-print">
        <div className="frame panel-masthead">
          <Link className="wordmark" to="/dashboard" aria-label={t('Lume, inicio')}>
            <LumeMark />
            Lume
          </Link>
          <nav aria-label={t('Principal')} className="panel-nav">
            <Link to="/dashboard">{t('Sesiones')}</Link>
            <Link to="/equipo">{t('Equipo')}</Link>
            <Link to="/ajustes">{t('Ajustes')}</Link>
            {desktop && <a href="/support/index.html">{t('Recibir asistencia')}</a>}
          </nav>
          {user && (
            <div className="panel-person">
              <span>{user.name ?? user.email}</span>
              <button
                type="button"
                aria-label={t('Cerrar sesión')}
                onClick={() => {
                  leaving.current = true;
                  void signOut();
                }}
              >
                <LogOut size={17} aria-hidden />
                <span aria-hidden>{t('Salir')}</span>
              </button>
            </div>
          )}
        </div>
      </header>
      <main className="frame panel-page">{children}</main>
    </>
  );
}
