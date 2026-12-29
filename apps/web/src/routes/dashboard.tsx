import {
  sessionOutcomeSchema,
  type ListSessionsResponse,
  type Session,
  type SessionStatsResponse,
} from '@lume/protocol';
import { formatDate, t } from '@lume/ui';
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { createRoute, Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';

import { Route as RootRoute } from './__root';

import { AppShell } from '@/components/layout/app-shell';
import { NewSession } from '@/components/new-session';
import { accountRequest, requireAccount } from '@/lib/account';
import { Problem } from '@/panel/problem';
import { durationOf, minutesWords, outcomes, personWords, statuses } from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

/** What is being looked for is in the address, so going back finds it as it was. */
const searchSchema = z.object({
  q: z.string().max(120).optional().catch(undefined),
  resultado: sessionOutcomeSchema.or(z.literal('UNUSED')).optional().catch(undefined),
  dias: z
    .union([z.literal(7), z.literal(30), z.literal(365)])
    .optional()
    .catch(undefined),
  mias: z.literal(true).optional().catch(undefined),
});
export type Search = z.infer<typeof searchSchema>;

function DashboardPage(): JSX.Element {
  return (
    <AppShell>
      <h1 className="page-title">{t('Sesiones')}</h1>
      <NewSession />
      <OpenSessions />
      <History />
    </AppShell>
  );
}

/** The ones somebody can still enter. */
function OpenSessions(): JSX.Element | null {
  const id = useId();
  const user = useAuthStore((state) => state.user);
  const { data } = useQuery({
    queryKey: ['sessions', 'list', 'open', user?.id],
    queryFn: () => accountRequest<ListSessionsResponse>('/sessions?open=true&limit=50'),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const cache = useQueryClient();
  const open = useRef<readonly string[]>([]);
  useEffect(() => {
    const ids = data?.sessions.map((session) => session.id) ?? [];
    if (data && open.current.some((before) => !ids.includes(before))) {
      // One of them has just ended: from now on it is in the history.
      void cache.invalidateQueries({ queryKey: ['sessions', 'list', 'past'] });
      void cache.invalidateQueries({ queryKey: ['sessions', 'stats'] });
    }
    open.current = ids;
  }, [data, cache]);
  if (!data?.sessions.length) {
    return null;
  }
  const isMine = ({ hostUserId }: Session) => hostUserId === user?.id;
  const sessions = [...data.sessions].sort((a, b) => Number(isMine(b)) - Number(isMine(a)));
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Abiertas ahora')}
      </h2>
      <ul className="rows">
        {sessions.map((session) => (
          <li key={session.id} className="open-row">
            <div className="min-w-0">
              <p className="font-semibold [overflow-wrap:anywhere]">
                {session.clientName ?? t('Cliente sin nombre')}
              </p>
              <p className="text-sm text-ink-secondary">
                <span className={session.status === 'ACTIVE' ? 'font-semibold text-primary' : ''}>
                  {statuses[session.status]()}
                </span>
                {isMine(session)
                  ? ''
                  : ` · ${t('Atiende {name}', { name: personWords(session.hostName) })}`}
              </p>
            </div>
            <span className="session-code">{session.code}</span>
            {isMine(session) ? (
              <Link
                className="action-secondary"
                to="/session/$code"
                params={{ code: session.code }}
              >
                {t('Abrir')}
              </Link>
            ) : (
              <Link className="action-secondary" to="/sesiones/$id" params={{ id: session.id }}>
                {t('Ver')}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function History(): JSX.Element {
  const id = useId();
  const search = useSearch({ from: Route.id });
  const user = useAuthStore((state) => state.user);
  const list = useInfiniteQuery({
    queryKey: ['sessions', 'list', 'past', user?.id, search],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      accountRequest<ListSessionsResponse>(`/sessions?${listQuery(search, pageParam)}`, { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const sessions = list.data?.pages.flatMap((page) => page.sessions);
  const filtered = Object.values(search).some((value) => value !== undefined);
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Historial')}
      </h2>
      <Figures />
      {(filtered || Boolean(sessions?.length)) && <Filters search={search} />}
      {list.isPending && <p role="status">{t('Cargando el historial…')}</p>}
      {list.isError && (
        <Problem
          error={list.error}
          busy={list.isFetching}
          retry={() => (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch())}
        />
      )}
      {sessions?.length === 0 &&
        (filtered ? (
          <p className="rows-empty">
            {t('Ninguna sesión coincide con lo que buscas.')}{' '}
            <Link to="/dashboard" search={{}} className="text-link min-h-11">
              {t('Ver todas')}
            </Link>
          </p>
        ) : (
          <p className="rows-empty">
            {t('Aquí quedará cada sesión que termines, con lo que se hizo y lo que se permitió.')}
          </p>
        ))}
      {sessions && sessions.length > 0 && (
        <ul className="rows" aria-busy={list.isPlaceholderData}>
          {sessions.map((session) => (
            <li key={session.id}>
              <PastSession session={session} search={search} team={Boolean(user?.organizationId)} />
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && !list.isFetchNextPageError && (
        <button
          type="button"
          className="action-secondary mt-4"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? t('Cargando…') : t('Ver más')}
        </button>
      )}
    </section>
  );
}

function PastSession({
  session,
  search,
  team,
}: {
  session: Session;
  search: Search;
  team: boolean;
}): JSX.Element {
  const { outcome, status, startedAt, endedAt } = session;
  return (
    <Link
      className="past-row"
      to="/sesiones/$id"
      params={{ id: session.id }}
      state={{ list: search }}
    >
      <span className="past-who">
        <strong>{session.clientName ?? t('Cliente sin nombre')}</strong>
        {session.summary && <span className="past-summary">{session.summary}</span>}
      </span>
      <span className="past-when">
        <time dateTime={session.createdAt}>{formatDate(session.createdAt)}</time>
        <span>
          {[team && personWords(session.hostName), durationOf(startedAt, endedAt)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className="past-outcome" data-outcome={outcome ?? undefined}>
        {outcome
          ? outcomes[outcome]()
          : status === 'CANCELLED'
            ? statuses.CANCELLED()
            : t('Sin indicar')}
      </span>
      <ArrowRight size={17} aria-hidden />
    </Link>
  );
}

function Filters({ search }: { search: Search }): JSX.Element {
  const navigate = useNavigate({ from: Route.fullPath });
  const [text, setText] = useState(search.q ?? '');
  const change = (changes: Partial<Search>) =>
    void navigate({ search: (now) => ({ ...now, ...changes }), replace: true });

  // Searches when they stop writing. What is in the box is theirs, unless what
  // is being looked for changes from outside, such as a link to the whole list.
  const asked = useRef(search.q);
  useEffect(() => {
    if (search.q !== asked.current) {
      asked.current = search.q;
      setText(search.q ?? '');
    }
  }, [search.q]);
  useEffect(() => {
    const q = text.trim() || undefined;
    if (q === asked.current) {
      return;
    }
    const timer = setTimeout(() => {
      asked.current = q;
      change({ q });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  return (
    <search className="filters">
      <input
        type="search"
        className="field"
        aria-label={t('Buscar en el historial')}
        placeholder={t('Cliente, código, referencia o resumen')}
        maxLength={120}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <select
        className="field"
        aria-label={t('Resultado')}
        value={search.resultado ?? ''}
        onChange={(event) =>
          change({ resultado: (event.target.value || undefined) as Search['resultado'] })
        }
      >
        <option value="">{t('Cualquier resultado')}</option>
        {sessionOutcomeSchema.options.map((value) => (
          <option key={value} value={value}>
            {outcomes[value]()}
          </option>
        ))}
        <option value="UNUSED">{t('Códigos sin usar')}</option>
      </select>
      <select
        className="field"
        aria-label={t('Fecha')}
        value={search.dias ?? ''}
        onChange={(event) =>
          change({ dias: (Number(event.target.value) || undefined) as Search['dias'] })
        }
      >
        <option value="">{t('Cualquier fecha')}</option>
        <option value={7}>{t('Últimos 7 días')}</option>
        <option value={30}>{t('Últimos 30 días')}</option>
        <option value={365}>{t('Último año')}</option>
      </select>
      <TeamFilter mine={search.mias ?? false} onChange={(mias) => change({ mias })} />
    </search>
  );
}

function TeamFilter({
  mine,
  onChange,
}: {
  mine: boolean;
  onChange: (mine: true | undefined) => void;
}): JSX.Element | null {
  const team = useAuthStore((state) => state.user?.organizationId);
  if (!team) {
    return null;
  }
  return (
    <label className="filter-mine">
      <input
        type="checkbox"
        checked={mine}
        onChange={(event) => onChange(event.target.checked || undefined)}
      />
      {t('Solo las mías')}
    </label>
  );
}

/** The last thirty days in one line. */
function Figures(): JSX.Element | null {
  const user = useAuthStore((state) => state.user);
  const { data } = useQuery({
    queryKey: ['sessions', 'stats', user?.id],
    queryFn: () => accountRequest<SessionStatsResponse>('/sessions/stats'),
  });
  if (!data?.sessions) {
    return null;
  }
  const { sessions, minutes, resolved, withOutcome, ratings, averageRating } = data;
  return (
    <dl className="figures" aria-label={t('Últimos 30 días')}>
      <div>
        <dt>{t('Sesiones en 30 días')}</dt>
        <dd>{sessions}</dd>
      </div>
      <div>
        <dt>{t('Tiempo de atención')}</dt>
        <dd>{minutesWords(minutes)}</dd>
      </div>
      {withOutcome > 0 && (
        <div>
          <dt>{t('Resueltas')}</dt>
          <dd>{t('{resolved} de {total}', { resolved, total: withOutcome })}</dd>
        </div>
      )}
      {averageRating !== null && (
        <div>
          <dt>{t('Valoración de clientes')}</dt>
          <dd>
            {t('{average} de 5', {
              average: averageRating.toLocaleString(document.documentElement.lang || 'es-ES'),
            })}{' '}
            <small>({ratings})</small>
          </dd>
        </div>
      )}
    </dl>
  );
}

function listQuery({ q, resultado, dias, mias }: Search, cursor: string | null): URLSearchParams {
  const query = new URLSearchParams({ limit: '20' });
  const set = (name: string, value: string | undefined) => value && query.set(name, value);
  // A code nobody used is not something that happened, unless they ask for those.
  set('status', resultado === 'UNUSED' ? 'CANCELLED' : 'ENDED');
  set('outcome', resultado === 'UNUSED' ? undefined : resultado);
  set('q', q);
  set('mine', mias && 'true');
  set('cursor', cursor ?? undefined);
  if (dias) {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - dias);
    set('from', from.toISOString());
  }
  return query;
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/dashboard',
  validateSearch: searchSchema,
  beforeLoad: requireAccount,
  component: DashboardPage,
});
