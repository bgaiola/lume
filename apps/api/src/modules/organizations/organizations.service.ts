import { randomInt } from 'node:crypto';
import { type Readable } from 'node:stream';

import {
  type AuthenticatedUser,
  type CreateOrganizationRequest,
  type Organization,
  type UpdateOrganizationRequest,
} from '@lume/protocol';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type Prisma, type Organization as OrganizationRow, type User } from '@prisma/client';

import { isUniqueViolation, PrismaService } from '../../common/prisma/prisma.service';
import { SessionEndingService, stillOpen } from '../sessions/session-ending.service';
import { SessionHistoryService } from '../sessions/session-history.service';
import { nameOf, toAuthenticatedUser } from '../users/person';

import { TeamService } from './team.service';

const longestSlug = 40;
const suffixLength = 6;
/** Its whole history changes hands in one transaction. */
const closingLimitMs = 60_000;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly team: TeamService,
    private readonly history: SessionHistoryService,
    private readonly ending: SessionEndingService,
  ) {}

  async findById(id: string): Promise<Organization> {
    const org = await this.prisma.organization.findUnique({ where: { id } });
    if (!org) {
      throw notFound();
    }
    return toOrganization(org);
  }

  /** All that belongs to a company, to take it somewhere else. Not what opens a door here. */
  async export(user: AuthenticatedUser): Promise<Readable> {
    const id = this.team.companyRunBy(user);
    const company = await this.prisma.organization.findUnique({
      where: { id },
      include: {
        users: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        invitations: { where: { expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'asc' } },
        apiKeys: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!company) {
      throw notFound();
    }
    const head = {
      exportedAt: new Date().toISOString(),
      organization: toOrganization(company),
      members: company.users.map(({ name, email, role, joinedAt, createdAt }) => ({
        name,
        email,
        role,
        since: joinedAt ?? createdAt,
      })),
      invitations: company.invitations.map(({ email, role, expiresAt }) => ({
        email,
        role,
        expiresAt,
      })),
      apiKeys: company.apiKeys.map(({ name, prefix, createdAt, lastUsedAt }) => ({
        name,
        prefix,
        createdAt,
        lastUsedAt,
      })),
    };
    return this.history.export(head, [{ organizationId: id }]);
  }

  /** Opens a company for somebody without one, who owns it from then on. */
  async createFor(userId: string, input: CreateOrganizationRequest): Promise<Organization> {
    const { name, slug: chosen } = input;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const slug = chosen ?? slugFor(name, attempt > 0);
      try {
        return toOrganization(await this.open(userId, name, slug));
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        if (chosen) {
          throw slugTaken();
        }
      }
    }
    throw new ServiceUnavailableException('Could not allocate a unique slug');
  }

  async update(
    user: AuthenticatedUser,
    { name, slug }: UpdateOrganizationRequest,
  ): Promise<Organization> {
    try {
      return toOrganization(
        await this.team.change(user, (tx, id) =>
          tx.organization.update({ where: { id }, data: { name, slug } }),
        ),
      );
    } catch (error) {
      throw isUniqueViolation(error) ? slugTaken() : error;
    }
  }

  /**
   * Undoes the company of somebody who is alone in it, and may have to join
   * another one. Its history stays with them. Its invitations and keys go.
   */
  async close(user: AuthenticatedUser): Promise<AuthenticatedUser> {
    const { person, left } = await this.team.inside(
      user,
      async (tx, organizationId, { id }) => {
        if (await tx.user.count({ where: { organizationId, id: { not: id } } })) {
          throw new ConflictException(
            'No se puede deshacer una empresa en la que hay más personas. Si quieres irte, puedes salir de ella.',
          );
        }
        // A session they are opening at this moment comes before, or not at all.
        await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${id} FOR UPDATE`;
        // Somebody whom its program named may be in the middle of one.
        const open = await tx.session.findMany({
          where: { organizationId, hostUserId: { not: id }, ...stillOpen },
          select: { id: true },
        });
        await this.inherit(tx, organizationId, id);
        // The database lets go of its person and its sessions, and deletes the rest.
        await tx.organization.delete({ where: { id: organizationId } });
        const alone = await tx.user.findUniqueOrThrow({ where: { id } });
        return { person: toAuthenticatedUser(alone), left: open };
      },
      closingLimitMs,
    );
    await this.ending.leave(left);
    return person;
  }

  /**
   * What others gave for the company must not go to them when it is undone. It
   * passes to its last person, and the notes keep who gave it.
   */
  private async inherit(
    tx: Prisma.TransactionClient,
    organizationId: string,
    heirId: string,
  ): Promise<void> {
    const byOthers = { organizationId, hostUserId: { not: heirId } };
    // Until none is left: whoever was erasing their account when their turn came
    // has left their sessions to nobody, who is not among those just found.
    while (await tx.session.count({ where: byOthers })) {
      const hosts = await tx.$queryRaw<Pick<User, 'id' | 'name' | 'email'>[]>`
        SELECT "id", "name", "email" FROM "User"
        WHERE "id" <> ${heirId} AND "id" IN (
          SELECT "hostUserId" FROM "Session" WHERE "organizationId" = ${organizationId}
        )
        FOR KEY SHARE`;
      for (const host of hosts) {
        await tx.$executeRaw`
          UPDATE "Session" SET
            "hostUserId" = ${heirId},
            "hostName" = NULL,
            "notes" = concat_ws(
              chr(10) || chr(10), "notes", 'Atendida por: ' || coalesce("hostName", ${nameOf(host)})
            ),
            "updatedAt" = now() AT TIME ZONE 'UTC'
          WHERE "organizationId" = ${organizationId} AND "hostUserId" = ${host.id}`;
      }
    }
  }

  private open(userId: string, name: string, slug: string): Promise<OrganizationRow> {
    return this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.create({ data: { name, slug } });
      // The condition decides when the button is pressed twice, and undoes the second company.
      const { count } = await tx.user.updateMany({
        where: { id: userId, organizationId: null },
        data: { organizationId: organization.id, role: 'OWNER' },
      });
      if (!count) {
        throw new ConflictException('Ya perteneces a una empresa.');
      }
      return organization;
    });
  }
}

const notFound = (): Error => new NotFoundException('Organization not found');

const slugTaken = (): Error =>
  new ConflictException('Esa dirección ya la usa otra empresa. Elige una distinta.');

function toOrganization({ id, name, slug, plan, createdAt }: OrganizationRow): Organization {
  return { id, name, slug, plan, createdAt: createdAt.toISOString() };
}

/** The name as part of an address, with something added when that one is taken. */
function slugFor(name: string, taken: boolean): string {
  const words = name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, longestSlug - suffixLength - 1)
    .replace(/^-+|-+$/g, '');
  const slug = words.length < 2 ? 'empresa' : words;
  const suffix = randomInt(36 ** suffixLength)
    .toString(36)
    .padStart(suffixLength, '0');
  return taken ? `${slug}-${suffix}` : slug;
}
