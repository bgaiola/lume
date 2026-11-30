import { type ListSessionsResponse, type Session } from '@lume/protocol';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, createRoute, redirect } from '@tanstack/react-router';
import { ArrowUpRight, Monitor, Plus } from 'lucide-react';

import { Route as RootRoute } from './__root';

import { AppShell } from '@/components/layout/app-shell';
import { apiRequest } from '@/lib/api';
import { useAuthStore } from '@/stores/auth-store';

const statusLabel: Record<Session['status'], string> = {
  PENDING: 'Esperando',
  ACTIVE: 'Activa',
  ENDED: 'Finalizada',
  CANCELLED: 'Cancelada',
};
const dateFormat = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' });

function DashboardPage() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const user = useAuthStore((s) => s.user);
  const list = useInfiniteQuery({
    queryKey: ['sessions', 'list', user?.id],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });
      if (pageParam) {
        params.set('cursor', pageParam);
      }
      return apiRequest<ListSessionsResponse>(`/sessions?${params}`, { token: accessToken });
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const sessions = list.data?.pages.flatMap((page) => page.sessions);
  return (
    <AppShell>
      <header className="dashboard-head">
        <div>
          <h1 className="page-title">Sesiones</h1>
          <p className="mt-3 text-ink-secondary">
            Crea un código para atender a un cliente o retoma una sesión abierta.
          </p>
        </div>
        <Link to="/session/new" className="action-primary">
          <Plus size={18} aria-hidden /> Nueva sesión
        </Link>
      </header>
      <section className="mt-9 md:mt-12" aria-labelledby="history-title">
        <h2 className="section-title mb-5" id="history-title">
          Historial de sesiones
        </h2>
        {list.isPending && <p role="status">Cargando sesiones…</p>}
        {list.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            No se han podido cargar las sesiones.
            <button
              className="action-secondary"
              onClick={() =>
                void (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch())
              }
            >
              Reintentar
            </button>
          </div>
        )}
        {sessions?.length === 0 && (
          <div className="flex items-start gap-4 border-y border-line bg-card px-4 py-8">
            <Monitor aria-hidden size={24} />
            <div>
              <p className="font-semibold">Aún no tienes sesiones.</p>
              <p className="mt-1 text-sm text-ink-secondary">
                Cuando crees la primera, aquí verás su código y su estado.
              </p>
            </div>
          </div>
        )}
        {sessions && sessions.length > 0 && (
          <ul className="divide-y divide-line border-y border-line">
            {sessions.map((session) => {
              const open =
                session.hostUserId === user?.id && ['PENDING', 'ACTIVE'].includes(session.status);
              return (
                <li className="history-row" key={session.id}>
                  <div className="min-w-0">
                    <p className="break-words font-semibold">
                      {session.clientName ?? 'Sin nombre de cliente'}
                    </p>
                    <time className="text-sm text-ink-secondary" dateTime={session.createdAt}>
                      {dateFormat.format(new Date(session.createdAt))}
                    </time>
                  </div>
                  <span className="font-mono text-sm tracking-widest">{session.code}</span>
                  <span
                    className={`text-sm ${session.status === 'ACTIVE' ? 'font-semibold text-primary' : 'text-ink-secondary'}`}
                  >
                    {statusLabel[session.status]}
                  </span>
                  {open && (
                    <Link
                      className="text-link min-h-11 text-sm font-semibold"
                      to="/session/$code"
                      params={{ code: session.code }}
                      aria-label={`Abrir sesión ${session.code}`}
                    >
                      Abrir <ArrowUpRight size={15} aria-hidden />
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {list.hasNextPage && !list.isFetchNextPageError && (
          <button
            className="action-secondary mt-4"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? 'Cargando…' : 'Ver más sesiones'}
          </button>
        )}
      </section>
    </AppShell>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/dashboard',
  beforeLoad: () => {
    if (!useAuthStore.getState().isAuthenticated()) {
      throw redirect({ to: '/login' });
    }
  },
  component: DashboardPage,
});
