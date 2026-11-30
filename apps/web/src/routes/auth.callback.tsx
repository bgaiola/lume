import { type AuthSession } from '@lume/protocol';
import { useMutation } from '@tanstack/react-query';
import { createRoute, Link, useNavigate, useSearch } from '@tanstack/react-router';
import { z } from 'zod';

import { Route as RootRoute } from './__root';

import { ApiClientError, apiRequest } from '@/lib/api';
import { useAuthStore } from '@/stores/auth-store';

const searchSchema = z.object({
  token: z.string().optional(),
});

function AuthCallbackPage() {
  const { token } = useSearch({ from: Route.id });
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const signedIn = useAuthStore((s) => s.isAuthenticated());

  const exchange = useMutation({
    mutationFn: (input: { token: string }) =>
      apiRequest<AuthSession>('/auth/magic-link/callback', {
        method: 'POST',
        body: input,
      }),
    onSuccess: (session) => {
      setSession(session);
      void navigate({ to: '/dashboard', replace: true });
    },
  });

  if (!token || exchange.isError) {
    const invalidLink =
      !token || (exchange.error instanceof ApiClientError && exchange.error.statusCode === 401);
    return (
      <main className="frame flex min-h-screen flex-col items-center justify-center gap-4 text-center">
        <h1 className="section-title">No se pudo iniciar sesión.</h1>
        <p role="alert" className="text-ink-secondary">
          {invalidLink
            ? 'Este enlace ya se ha usado, ha caducado o no es válido.'
            : 'No se ha podido conectar con el servicio de acceso.'}
        </p>
        {signedIn && (
          <Link to="/dashboard" replace className="action-primary">
            Abrir mi panel
          </Link>
        )}
        <Link to="/login" replace className={signedIn ? 'action-secondary' : 'action-primary'}>
          Pedir otro enlace
        </Link>
      </main>
    );
  }
  return (
    <main className="frame flex min-h-screen flex-col items-center justify-center gap-4 text-center">
      <h1 className="section-title">Accede a tu cuenta</h1>
      <button
        type="button"
        className="action-primary"
        disabled={exchange.isPending}
        onClick={() => exchange.mutate({ token })}
      >
        {exchange.isPending ? 'Iniciando sesión...' : 'Entrar en Lume'}
      </button>
    </main>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/auth/callback',
  validateSearch: searchSchema,
  component: AuthCallbackPage,
});
