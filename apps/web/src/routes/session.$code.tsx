import { sessionCodeSchema } from '@lume/protocol';
import { t, Wordmark } from '@lume/ui';
import { useQuery } from '@tanstack/react-query';
import { createRoute, Link, redirect, useParams } from '@tanstack/react-router';
import { useState } from 'react';

import { Route as RootRoute } from './__root';

import { ApiClientError } from '@/lib/api';
import { enterSession, type RoomAccess } from '@/room/access';
import { readLinkAccess } from '@/room/link-access';
import { Room } from '@/room/room';
import { useAuthStore } from '@/stores/auth-store';

const account: RoomAccess = {
  scope: 'account',
  token: () => useAuthStore.getState().accessToken,
};

function SessionPage() {
  const { code } = useParams({ from: Route.id });
  // Another session is another room: nothing from this one stays behind.
  return <SessionEntrance key={code} code={code} />;
}

function SessionEntrance({ code }: { code: string }) {
  const [access] = useState<RoomAccess>(() => readLinkAccess(code) ?? account);
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['sessions', 'entry', code],
    queryFn: () => enterSession(code, access),
    // One entry for the whole visit. The next one asks for its own.
    staleTime: Infinity,
    gcTime: 0,
  });
  if (data) {
    return <Room entry={data} access={access} />;
  }
  const status = error instanceof ApiClientError ? error.statusCode : null;
  const gone = status === 404 || status === 410 || status === 409 || status === 400;
  return (
    <main className="frame flex min-h-dvh flex-col items-start justify-center gap-4">
      <Wordmark />
      {!error ? (
        <p role="status">{t('Abriendo la sesión…')}</p>
      ) : (
        <>
          <h1 className="section-title">{t('No se ha podido abrir la sesión')}</h1>
          <p role="alert" className="max-w-lg text-ink-secondary">
            {gone
              ? t('La sesión {code} ya ha terminado, o el código no es correcto.', { code })
              : status === 401 || status === 403
                ? t('No tienes acceso a esta sesión, o el enlace ha caducado.')
                : t('No hay conexión con Lume. Comprueba tu red y vuelve a intentarlo.')}
          </p>
          <div className="flex flex-wrap gap-2">
            {!gone && (
              <button
                type="button"
                className="action-primary"
                disabled={isFetching}
                onClick={() => void refetch()}
              >
                {t('Reintentar')}
              </button>
            )}
            {access.scope === 'account' && (
              <Link to="/dashboard" className="action-secondary">
                {t('Ir a las sesiones')}
              </Link>
            )}
          </div>
        </>
      )}
    </main>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/session/$code',
  params: {
    parse: ({ code }) => ({ code: sessionCodeSchema.catch('').parse(code.toUpperCase()) }),
    stringify: ({ code }) => ({ code }),
  },
  beforeLoad: ({ params, location }) => {
    if (!readLinkAccess(params.code) && !useAuthStore.getState().isAuthenticated()) {
      throw redirect({ to: '/login', search: { next: location.pathname } });
    }
  },
  component: SessionPage,
});
