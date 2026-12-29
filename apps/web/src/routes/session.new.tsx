import { t } from '@lume/ui';
import { createRoute } from '@tanstack/react-router';

import { Route as RootRoute } from './__root';

import { AppShell } from '@/components/layout/app-shell';
import { NewSession } from '@/components/new-session';
import { requireAccount } from '@/lib/account';

/** Other programs link here to start one. The front page has the same form. */
function NewSessionPage(): JSX.Element {
  return (
    <AppShell>
      <h1 className="page-title">{t('Nueva sesión')}</h1>
      <p className="mt-3 max-w-xl text-ink-secondary">
        {t(
          'Tendrás un código corto para tu cliente. Lo escribe en lumeapp.es, o entra con tu enlace.',
        )}
      </p>
      <NewSession autoFocus />
    </AppShell>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/session/new',
  beforeLoad: requireAccount,
  component: NewSessionPage,
});
