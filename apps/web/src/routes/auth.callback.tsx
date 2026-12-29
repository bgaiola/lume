import { type SignInResponse } from '@lume/protocol';
import { t, Wordmark } from '@lume/ui';
import { useMutation } from '@tanstack/react-query';
import { createRoute, Link, useRouter, useSearch } from '@tanstack/react-router';
import { z } from 'zod';

import { Route as RootRoute } from './__root';

import { ApiClientError, apiRequest } from '@/lib/api';
import { EnterSecondStep, useEntrance } from '@/panel/second-step';
import { problemWords } from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Behind the link in the message. It takes a press: some mail programs open
 * every link to look at it, and that would use it up.
 */
function AuthCallbackPage(): JSX.Element {
  const { token } = useSearch({ from: Route.id });
  const router = useRouter();
  const signedIn = useAuthStore((state) => state.isAuthenticated());
  const entrance = useEntrance();
  const enter = useMutation({
    mutationFn: (link: string) =>
      apiRequest<SignInResponse>('/auth/magic-link/callback', {
        method: 'POST',
        body: { token: link },
      }),
    onSuccess: entrance.enter,
  });
  const used = enter.error instanceof ApiClientError && enter.error.statusCode < 500;
  return (
    <main className="frame flex min-h-dvh flex-col items-start justify-center gap-5 py-10">
      <Wordmark />
      {entrance.ticket ? (
        <div>
          <h1 className="page-title">{t('Entrar en Lume')}</h1>
          <EnterSecondStep
            ticket={entrance.ticket}
            onEnter={entrance.enter}
            restart={() => void router.navigate({ to: '/login', replace: true })}
          />
        </div>
      ) : token && !used ? (
        <>
          <h1 className="page-title">{t('Entrar en Lume')}</h1>
          <button
            type="button"
            className="action-primary"
            disabled={enter.isPending}
            onClick={() => enter.mutate(token)}
          >
            {enter.isPending ? t('Entrando…') : t('Entrar en mi cuenta')}
          </button>
          {enter.error && (
            <p role="alert" className="text-danger">
              {problemWords(enter.error)}
            </p>
          )}
        </>
      ) : (
        <>
          <h1 className="page-title">{t('Este enlace ya no sirve')}</h1>
          <p role="alert" className="max-w-xl text-ink-secondary">
            {t('Cada enlace vale una vez y dura 15 minutos. Pide otro mensaje para entrar.')}
          </p>
          <div className="flex flex-wrap gap-2">
            {signedIn && (
              <Link to="/dashboard" replace className="action-primary">
                {t('Abrir mi panel')}
              </Link>
            )}
            <Link to="/login" replace className={signedIn ? 'action-secondary' : 'action-primary'}>
              {t('Pedir otro')}
            </Link>
          </div>
        </>
      )}
    </main>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/auth/callback',
  validateSearch: z.object({ token: z.string().optional().catch(undefined) }),
  component: AuthCallbackPage,
});
