import { type AuthenticatedUser, type InvitationPreview } from '@lume/protocol';
import { rich, t, Wordmark } from '@lume/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createRoute, Link, useNavigate, useParams } from '@tanstack/react-router';

import { Route as RootRoute } from './__root';

import { accountRequest, signOut } from '@/lib/account';
import { ApiClientError, apiRequest } from '@/lib/api';
import { Problem } from '@/panel/problem';
import { problemWords } from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

/** Behind the link of an invitation: who invites, to what, and one button. */
function InvitationPage(): JSX.Element {
  const { token } = useParams({ from: Route.id });
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { user, setUser } = useAuthStore();
  const signedIn = useAuthStore((state) => state.isAuthenticated());
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => apiRequest<InvitationPreview>(`/invitations/${encodeURIComponent(token)}`),
  });
  const accept = useMutation({
    mutationFn: () =>
      accountRequest<AuthenticatedUser>(`/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
      }),
    onSuccess: async (me) => {
      setUser(me);
      await cache.invalidateQueries({ queryKey: ['sessions'] });
      await navigate({ to: '/dashboard', replace: true });
    },
  });

  const gone = error instanceof ApiClientError && error.statusCode === 404;
  const here = signedIn && user ? user.email : null;
  return (
    <main className="frame flex min-h-dvh flex-col items-start justify-center gap-5 py-10">
      <Wordmark />
      {!data && !error && <p role="status">{t('Abriendo la invitación…')}</p>}
      {gone && (
        <>
          <h1 className="page-title">{t('Esta invitación ya no sirve')}</h1>
          <p className="max-w-xl text-ink-secondary">
            {t(
              'Puede que ya se haya usado, que la hayan retirado o que hayan pasado los 7 días que dura. Pide que te envíen otra.',
            )}
          </p>
          <Link to="/" className="action-secondary">
            {t('Ir al panel')}
          </Link>
        </>
      )}
      {error && !gone && <Problem error={error} busy={isFetching} retry={refetch} />}
      {data && (
        <>
          <h1 className="page-title">{data.organizationName}</h1>
          <p className="max-w-xl text-lg">
            {rich(
              '{who} te invita a formar parte de su equipo en Lume, el programa con el que atienden a sus clientes a distancia.',
              {
                who: <strong>{data.invitedBy}</strong>,
              },
            )}
          </p>
          {here === data.email ? (
            <button
              type="button"
              className="action-primary"
              disabled={accept.isPending}
              onClick={() => accept.mutate()}
            >
              {accept.isPending ? t('Entrando…') : t('Aceptar la invitación')}
            </button>
          ) : (
            <>
              {here && (
                <p className="max-w-xl text-ink-secondary">
                  {t('Ahora mismo estás en Lume como {here}, y la invitación es para {email}.', {
                    here,
                    email: data.email,
                  })}
                </p>
              )}
              <button
                type="button"
                className="action-primary"
                onClick={async () => {
                  if (here) {
                    await signOut();
                    cache.clear();
                  }
                  await navigate({
                    to: '/login',
                    search: { next: `/invitacion/${token}` },
                    state: { email: data.email },
                  });
                }}
              >
                {t('Entrar como {email}', { email: data.email })}
              </button>
            </>
          )}
          {accept.error && (
            <p role="alert" className="max-w-xl text-danger">
              {problemWords(accept.error)}
            </p>
          )}
        </>
      )}
    </main>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/invitacion/$token',
  component: InvitationPage,
});
