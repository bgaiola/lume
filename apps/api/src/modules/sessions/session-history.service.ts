import { Readable } from 'node:stream';

import {
  type AuthenticatedUser,
  type ListSessionsQuery,
  type SessionDetailResponse,
  type SessionStatsResponse,
} from '@lume/protocol';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { type Attendant } from '../auth/auth.guard';
import { nameOf } from '../users/person';

import { reachOf, visibleTo, type SessionScope } from './session-access.service';
import { sessionNotFound, type SessionKey } from './session-key';
import {
  toSessionDetail,
  whoIsNamedIn,
  withHost,
  withTimeline,
  type SessionRow,
  type SessionTimelineRow,
} from './session.presenter';

export type SessionFilter = Omit<ListSessionsQuery, 'mine'> & { externalRef?: string };

const { sql, join, empty } = Prisma;
const newestFirst = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.SessionOrderByWithRelationInput[];
const exportedAtOnce = 200;
/** As many as one session can have. */
const eventsAtOnce = 2_000;

/** Where a session is in the history, which has the newest first. */
interface Place {
  createdAt: Date;
  id: string;
}

/** The sessions that happened: the list, the search, the figures and the detail of one. */
@Injectable()
export class SessionHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthenticatedUser,
    { mine, ...filter }: ListSessionsQuery,
  ): Promise<SessionPage> {
    const scopes = visibleTo(user);
    return this.page(
      mine ? scopes.map((scope) => ({ ...scope, hostUserId: user.id })) : scopes,
      filter,
    );
  }

  /**
   * One page, newest first. Each scope is read on its own, along the index
   * that has it in order, so a page costs the same at the end of a long
   * history. Sessions of the same instant are told apart by their id.
   */
  async page(scopes: SessionScope[], filter: SessionFilter): Promise<SessionPage> {
    const { limit, cursor } = filter;
    // The place where the last page ended. One that the caller could not see leads nowhere.
    const after = cursor
      ? sql`(
          SELECT s."createdAt", s."id" FROM "Session" AS s
          WHERE s."id" = ${cursor} AND (${join(scopes.map(inScope), ' OR ')})
        )`
      : null;
    const places = await this.places(scopes, conditions(filter), after, limit + 1);
    const rows = await this.prisma.session.findMany({
      where: { id: { in: places.slice(0, limit).map(({ id }) => id) } },
      include: withHost,
      orderBy: newestFirst,
    });
    return { rows, nextCursor: places.length > limit ? (rows.at(-1)?.id ?? null) : null };
  }

  private places(
    scopes: SessionScope[],
    matching: Prisma.Sql,
    after: Prisma.Sql | null,
    count: number,
  ): Promise<Place[]> {
    const parts = scopes.map(
      (scope) => sql`(
        SELECT s."id", s."createdAt" FROM "Session" AS s
        WHERE ${inScope(scope)} ${matching}
          ${after ? sql`AND (s."createdAt", s."id") < ${after}` : empty}
        ORDER BY s."createdAt" DESC, s."id" DESC LIMIT ${count}
      )`,
    );
    return this.prisma.$queryRaw<Place[]>`
      SELECT "id", "createdAt" FROM (${join(parts, ' UNION ALL ')}) AS found
      ORDER BY "createdAt" DESC, "id" DESC LIMIT ${count}`;
  }

  async detail(who: Attendant, key: SessionKey): Promise<SessionDetailResponse> {
    const session = await this.prisma.session.findFirst({
      where: { AND: [key, reachOf(who)] },
      include: withTimeline,
    });
    if (!session) {
      throw sessionNotFound();
    }
    const [detail] = await this.present([session]);
    return detail as SessionDetailResponse;
  }

  /** With the names of the people in their record, as they are called now. */
  private async present(rows: SessionTimelineRow[]): Promise<SessionDetailResponse[]> {
    const ids = whoIsNamedIn(rows);
    const people = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const names = new Map(people.map((person) => [person.id, nameOf(person)]));
    return rows.map((row) => toSessionDetail(row, names));
  }

  /**
   * A JSON document for whoever takes their data somewhere else: what is in
   * `head`, and every session with all that happened in it. It is written while
   * it is read, because it may be years of work.
   */
  export(head: object, scopes: SessionScope[]): Readable {
    return Readable.from(this.documentWith(head, scopes));
  }

  private async *documentWith(head: object, scopes: SessionScope[]): AsyncGenerator<string> {
    yield `${JSON.stringify(head).slice(0, -1)},"sessions":[`;
    let separator = '';
    let last: Place | undefined;
    do {
      // By the place itself and not by its id: that session may be erased meanwhile.
      const after = last ? sql`(${instant(last.createdAt.getTime())}, ${last.id})` : null;
      const places = await this.places(scopes, empty, after, exportedAtOnce);
      for (const ids of await this.inLoads(places.map(({ id }) => id))) {
        const rows = await this.prisma.session.findMany({
          where: { id: { in: ids } },
          include: withTimeline,
          orderBy: newestFirst,
        });
        if (rows.length) {
          const details = await this.present(rows);
          yield separator + details.map((detail) => JSON.stringify(detail)).join(',');
          separator = ',';
        }
      }
      last = places.at(-1);
    } while (last);
    yield ']}';
  }

  /** Splits a page, because many very busy sessions together would fill the memory. */
  private async inLoads(ids: string[]): Promise<string[][]> {
    const counts = await this.prisma.sessionEvent.groupBy({
      by: ['sessionId'],
      where: { sessionId: { in: ids } },
      _count: true,
    });
    const eventsOf = new Map(counts.map(({ sessionId, _count }) => [sessionId, _count]));
    const loads: string[][] = [];
    let room = 0;
    for (const id of ids) {
      const events = eventsOf.get(id) ?? 0;
      if (!loads.length || events > room) {
        loads.push([]);
        room = eventsAtOnce;
      }
      loads.at(-1)?.push(id);
      room -= events;
    }
    return loads;
  }

  /** The last thirty days, for the front page. */
  async stats(user: AuthenticatedUser): Promise<SessionStatsResponse> {
    const [figures] = await this.prisma.$queryRaw<[SessionStatsResponse]>`
      SELECT
        count(*)::int AS "sessions",
        (coalesce(sum(extract(epoch FROM s."endedAt" - s."startedAt")), 0) / 60)::int AS "minutes",
        (count(*) FILTER (WHERE s."outcome" = 'RESOLVED'))::int AS "resolved",
        count(s."outcome")::int AS "withOutcome",
        count(s."rating")::int AS "ratings",
        round(avg(s."rating"), 1)::float8 AS "averageRating"
      FROM "Session" AS s
      WHERE (${join(visibleTo(user).map(inScope), ' OR ')})
        AND s."startedAt" IS NOT NULL
        AND s."createdAt" > now() AT TIME ZONE 'UTC' - interval '30 days'`;
    return figures;
  }
}

export interface SessionPage {
  rows: SessionRow[];
  nextCursor: string | null;
}

function inScope({ organizationId, hostUserId }: SessionScope): Prisma.Sql {
  const company =
    organizationId === null
      ? sql`s."organizationId" IS NULL`
      : sql`s."organizationId" = ${organizationId}`;
  return hostUserId === undefined ? company : sql`(${company} AND s."hostUserId" = ${hostUserId})`;
}

function conditions({
  status,
  open,
  outcome,
  from,
  to,
  q,
  externalRef,
}: SessionFilter): Prisma.Sql {
  const all: Prisma.Sql[] = [];
  if (status) {
    all.push(sql`s."status" = ${status}::"SessionStatus"`);
  }
  if (open !== undefined) {
    all.push(
      open ? sql`s."status" IN ('PENDING', 'ACTIVE')` : sql`s."status" IN ('ENDED', 'CANCELLED')`,
    );
  }
  if (outcome) {
    all.push(sql`s."outcome" = ${outcome}::"SessionOutcome"`);
  }
  if (from) {
    all.push(sql`s."createdAt" >= ${instant(Date.parse(from))}`);
  }
  if (to) {
    all.push(sql`s."createdAt" <= ${instant(Date.parse(to))}`);
  }
  if (externalRef) {
    all.push(sql`s."externalRef" = ${externalRef}`);
  }
  if (q) {
    // Looked for as it is written: `strpos` has no wildcards to escape. What is
    // looked for is a query of its own, so it is made plain once and not per row.
    const text = sql`concat_ws(chr(10), s."clientName", s."code", s."externalRef", s."summary")`;
    all.push(sql`strpos(${plain(text)}, (SELECT ${plain(sql`${q}::text`)})) > 0`);
  }
  return all.length ? sql`AND ${join(all, ' AND ')}` : empty;
}

/** As a number, because PostgreSQL does not read every date that a contract accepts. */
function instant(ms: number): Prisma.Sql {
  return sql`to_timestamp(${ms / 1_000}::float8) AT TIME ZONE 'UTC'`;
}

/**
 * Text without capitals or accents. Written with what every PostgreSQL has,
 * because some managed ones do not offer `unaccent`. NFD takes the accent off
 * its letter, so that it can be removed. The letters that do not come apart
 * are changed in both cases: `lower` leaves them alone in some locales.
 */
function plain(text: Prisma.Sql): Prisma.Sql {
  return sql`replace(translate(
    regexp_replace(lower(normalize(${text}, NFD)), '[\\u0300-\\u036f]', '', 'g'),
    'øØłŁđĐıẞ', 'oollddiß'
  ), 'ß', 'ss')`;
}
