import {
  type Session,
  type SessionDetailResponse,
  type SessionEvent,
  type SessionMetadata,
  type UpdateSessionRequest,
} from '@lume/protocol';
import { formatDate, formatTime, t, Wordmark } from '@lume/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createRoute, Link, useParams, useRouterState } from '@tanstack/react-router';
import { ArrowLeft, Printer } from 'lucide-react';
import { useId, type ReactNode } from 'react';

import { Route as RootRoute } from './__root';

import { AppShell } from '@/components/layout/app-shell';
import { LeaveGuard } from '@/components/leave-guard';
import { accountRequest, requireAccount } from '@/lib/account';
import { Ask } from '@/panel/ask';
import { HandOver } from '@/panel/hand-over';
import { OutcomeChoice } from '@/panel/outcome-choice';
import { Problem } from '@/panel/problem';
import { useCompany } from '@/panel/use-company';
import { useEdits } from '@/panel/use-edits';
import {
  durationOf,
  eventWords,
  outcomes,
  personWords,
  problemWords,
  statuses,
} from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

function SessionDetailPage(): JSX.Element {
  const { id } = useParams({ from: Route.id });
  const list = useRouterState({ select: ({ location }) => location.state.list });
  const user = useAuthStore((state) => state.user);
  const key = ['sessions', 'detail', id];
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: key,
    queryFn: () => accountRequest<SessionDetailResponse>(`/sessions/${encodeURIComponent(id)}`),
    // Somebody may still be in it.
    refetchInterval: ({ state }) => (isOpen(state.data?.session) ? 10_000 : false),
  });
  const mine = data?.session.hostUserId === user?.id;
  const manages = mine || user?.role === 'OWNER' || user?.role === 'ADMIN';
  return (
    <AppShell>
      <Link to="/dashboard" search={list ?? {}} className="text-link no-print min-h-11 text-sm">
        <ArrowLeft size={16} aria-hidden /> {t('Sesiones')}
      </Link>
      {error && !data && <Problem error={error} busy={isFetching} retry={refetch} />}
      {!data && !error && <p role="status">{t('Cargando la sesión…')}</p>}
      {data && (
        <>
          <div className="print-only mb-8">
            <Wordmark />
            <p className="mt-1">{t('Informe de asistencia remota')}</p>
          </div>
          <Head detail={data} mine={mine} manages={manages} />
          <div className="detail">
            <div>
              <Report detail={data} />
              {manages ? (
                <Write key={data.session.id} detail={data} />
              ) : (
                <Notes>{data.notes}</Notes>
              )}
            </div>
            <Timeline events={data.events} />
          </div>
        </>
      )}
    </AppShell>
  );
}

const isOpen = (session: Session | undefined): boolean =>
  session?.status === 'PENDING' || session?.status === 'ACTIVE';

function Head({
  detail: { session },
  mine,
  manages,
}: {
  detail: SessionDetailResponse;
  mine: boolean;
  manages: boolean;
}): JSX.Element {
  const cache = useQueryClient();
  const open = isOpen(session);
  return (
    <header className="detail-head">
      <h1 className="page-title">{session.clientName ?? t('Cliente sin nombre')}</h1>
      <div className="no-print flex flex-wrap gap-2">
        {open && mine && (
          <Link className="action-primary" to="/session/$code" params={{ code: session.code }}>
            {t('Volver a entrar')}
          </Link>
        )}
        {open && manages && <HandOver session={session} />}
        {open && manages && (
          <Ask
            className="action-stop"
            label={t('Finalizar la sesión')}
            title={t('¿Finalizar esta sesión?')}
            confirm={t('Finalizar')}
            run={async () => {
              await accountRequest(`/sessions/${session.id}/end`, { method: 'POST' });
              await cache.invalidateQueries({ queryKey: ['sessions'] });
            }}
          >
            <p>{t('Las dos personas saldrán y el código dejará de servir.')}</p>
          </Ask>
        )}
        {!open && (
          <button type="button" className="action-secondary" onClick={() => window.print()}>
            <Printer size={17} aria-hidden /> {t('Imprimir o guardar en PDF')}
          </button>
        )}
      </div>
    </header>
  );
}

/** What a customer may be given on paper. The notes stay inside. */
function Report({ detail }: { detail: SessionDetailResponse }): JSX.Element {
  const { session, ratingComment } = detail;
  const { company } = useCompany();
  const facts: [string, ReactNode][] = [
    [t('Fecha'), formatDate(session.startedAt ?? session.createdAt)],
    [t('Duración'), durationOf(session.startedAt, session.endedAt)],
    [t('Atiende'), [personWords(session.hostName), company?.name].filter(Boolean).join(', ')],
    [
      t('Estado'),
      isOpen(session) || session.status === 'CANCELLED' ? statuses[session.status]() : '',
    ],
    [t('Equipo del cliente'), deviceWords(session.metadata)],
    [
      t('Código'),
      <span key="code" className="session-code">
        {session.code}
      </span>,
    ],
    [t('Referencia'), session.externalRef],
    [
      t('Valoración'),
      session.rating && (
        <>
          {t('{rating} de 5', { rating: session.rating })}
          {ratingComment && <q className="mt-1 block">{ratingComment}</q>}
        </>
      ),
    ],
  ];
  return (
    <>
      <dl className="detail-facts">
        {facts.map(
          ([name, value]) =>
            value && (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <div className="print-only mt-6">
        {session.outcome && (
          <p>
            <strong>{t('Resultado')}:</strong> {outcomes[session.outcome]()}
          </p>
        )}
        {session.summary && <p className="mt-2 whitespace-pre-wrap">{session.summary}</p>}
      </div>
    </>
  );
}

function deviceWords(metadata: SessionMetadata | null): string {
  if (!metadata) {
    return '';
  }
  const { os, osVersion, browser, browserVersion, screenWidth, screenHeight } = metadata;
  return [
    [os, osVersion].filter(Boolean).join(' '),
    [browser, browserVersion].filter(Boolean).join(' '),
    screenWidth && screenHeight && `${screenWidth} x ${screenHeight}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** How it went, for whoever looks at this months later. */
function Write({ detail }: { detail: SessionDetailResponse }): JSX.Element {
  const id = useId();
  const cache = useQueryClient();
  // Whoever attends may be writing at this moment, from the room.
  const { values, changes, changed, edit, settle } = useEdits({
    clientName: detail.session.clientName ?? '',
    outcome: detail.session.outcome,
    summary: detail.session.summary ?? '',
    notes: detail.notes ?? '',
  });
  const save = useMutation({
    mutationFn: (sent: typeof changes) => {
      const texts = Object.entries(sent).map(([name, value]) => [
        name,
        typeof value === 'string' ? value.trim() || null : value,
      ]);
      const body = Object.fromEntries(texts) as UpdateSessionRequest;
      return accountRequest<SessionDetailResponse>(`/sessions/${detail.session.id}`, {
        method: 'PATCH',
        body,
      });
    },
    onSuccess: (saved, sent) => {
      cache.setQueryData(['sessions', 'detail', detail.session.id], saved);
      settle(sent);
      void cache.invalidateQueries({ queryKey: ['sessions', 'list'] });
      void cache.invalidateQueries({ queryKey: ['sessions', 'stats'] });
    },
  });

  return (
    <form
      className="no-print mt-8 grid gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !save.isPending) {
          save.mutate(changes);
        }
      }}
    >
      <LeaveGuard
        losses={() =>
          changed
            ? [
                {
                  text: t('Hay cambios sin guardar.'),
                  save: () =>
                    save.mutateAsync(changes).then(
                      () => true,
                      () => false,
                    ),
                },
              ]
            : []
        }
      />
      <OutcomeChoice value={values.outcome} onChange={(outcome) => edit({ outcome })} />
      <div className="grid gap-2">
        <label htmlFor={`${id}-summary`} className="font-semibold">
          {t('Resumen')}
        </label>
        <textarea
          id={`${id}-summary`}
          className="field min-h-28"
          maxLength={4_000}
          value={values.summary}
          onChange={(event) => edit({ summary: event.target.value })}
        />
      </div>
      <div className="grid gap-2">
        <label htmlFor={`${id}-notes`} className="font-semibold">
          {t('Notas internas')}
        </label>
        <textarea
          id={`${id}-notes`}
          className="field min-h-40"
          maxLength={20_000}
          aria-describedby={`${id}-notes-hint`}
          value={values.notes}
          onChange={(event) => edit({ notes: event.target.value })}
        />
        <p id={`${id}-notes-hint`} className="text-sm text-ink-secondary">
          {t('Solo las ve tu empresa. No salen en el informe.')}
        </p>
      </div>
      <div className="grid max-w-md gap-2">
        <label htmlFor={`${id}-client`} className="font-semibold">
          {t('Nombre del cliente')}
        </label>
        <input
          id={`${id}-client`}
          className="field"
          maxLength={120}
          value={values.clientName}
          onChange={(event) => edit({ clientName: event.target.value })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="action-primary" disabled={!changed || save.isPending}>
          {save.isPending ? t('Guardando…') : t('Guardar')}
        </button>
        <p role="status" className="text-sm">
          {save.isSuccess && !changed && t('Guardado.')}
        </p>
      </div>
      {save.error && (
        <p role="alert" className="text-danger">
          {problemWords(save.error)}
        </p>
      )}
    </form>
  );
}

function Notes({ children }: { children: string | null }): JSX.Element | null {
  return children ? (
    <section className="no-print mt-8">
      <h2 className="font-semibold">{t('Notas internas')}</h2>
      <p className="mt-2 whitespace-pre-wrap">{children}</p>
    </section>
  ) : null;
}

/** Who did and allowed what, in order. Nobody can change it afterwards. */
function Timeline({ events }: { events: SessionEvent[] }): JSX.Element {
  const id = useId();
  return (
    <section aria-labelledby={id} className="timeline">
      <h2 id={id} className="section-title">
        {t('Qué pasó')}
      </h2>
      <p className="mb-4 mt-1 text-sm text-ink-secondary">
        {t('Los permisos los anota el equipo del cliente. Nadie puede cambiar este registro.')}
      </p>
      <ol>
        {events.map((event) => (
          <li key={event.id} data-permission={/_(ALLOWED|DENIED)$/.test(event.kind) || undefined}>
            <time dateTime={event.at}>{formatTime(event.at)}</time>
            <span>{eventWords(event)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/sesiones/$id',
  beforeLoad: requireAccount,
  component: SessionDetailPage,
});
