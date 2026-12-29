import {
  type ApiKey,
  type AuthenticatedUser,
  type CreateApiKeyRequest,
  type CreateApiKeyResponse,
} from '@lume/protocol';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Prisma } from '@prisma/client';

import { digestOf, newSecret } from '../../common/crypto/secrets';
import { PrismaService } from '../../common/prisma/prisma.service';
import { nameOf, nobody } from '../users/person';

import { TeamService } from './team.service';

const mostKeys = 20;
const wellFormed = /^lume_[A-Za-z0-9_-]{43}$/;
const prefixLength = 11;
const useNotedEveryMs = 60_000;

const withAuthor = { createdBy: { select: { name: true, email: true } } } as const;
type ApiKeyRow = Prisma.ApiKeyGetPayload<{ include: typeof withAuthor }>;

export interface KnownKey {
  id: string;
  organizationId: string;
}

/** The keys other programs use to open sessions for a company. */
@Injectable()
export class ApiKeysService {
  private readonly log = new Logger(ApiKeysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly team: TeamService,
  ) {}

  async list(user: AuthenticatedUser): Promise<ApiKey[]> {
    const keys = await this.prisma.apiKey.findMany({
      where: { organizationId: this.team.companyRunBy(user) },
      include: withAuthor,
      orderBy: { createdAt: 'desc' },
    });
    return keys.map(toApiKey);
  }

  /** The secret is in this answer and nowhere else. */
  async create(
    user: AuthenticatedUser,
    { name }: CreateApiKeyRequest,
  ): Promise<CreateApiKeyResponse> {
    const secret = `lume_${newSecret()}`;
    const created = await this.team.change(user, async (tx, organizationId) => {
      if ((await tx.apiKey.count({ where: { organizationId } })) >= mostKeys) {
        throw new ConflictException(
          'La empresa ya tiene todas las claves que puede tener. Elimina alguna que no uses antes de crear otra.',
        );
      }
      return tx.apiKey.create({
        data: {
          organizationId,
          name,
          prefix: secret.slice(0, prefixLength),
          digest: digestOf(secret),
          createdById: user.id,
        },
        include: withAuthor,
      });
    });
    return { apiKey: toApiKey(created), secret };
  }

  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    const organizationId = this.team.companyRunBy(user);
    const { count } = await this.prisma.apiKey.deleteMany({ where: { id, organizationId } });
    if (!count) {
      throw new NotFoundException('API key not found');
    }
  }

  /**
   * Keeps a key, and its company, until what a program does with it is done.
   * The company goes first, because whoever changes or undoes it starts there.
   */
  async hold(tx: Prisma.TransactionClient, { id, organizationId }: KnownKey): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR SHARE`;
    const found = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM "ApiKey" WHERE "id" = ${id} FOR KEY SHARE`;
    if (!found.length) {
      throw invalidKey();
    }
  }

  /** Whose key it is, or null. */
  async identify(secret: string): Promise<KnownKey | null> {
    if (!wellFormed.test(secret)) {
      return null;
    }
    const key = await this.prisma.apiKey.findUnique({ where: { digest: digestOf(secret) } });
    if (!key) {
      return null;
    }
    const { id, organizationId, lastUsedAt } = key;
    if (!lastUsedAt || Date.now() - lastUsedAt.getTime() > useNotedEveryMs) {
      // `updateMany`, because it may have been deleted since.
      this.prisma.apiKey
        .updateMany({ where: { id }, data: { lastUsedAt: new Date() } })
        .catch((err: unknown) => this.log.warn({ err }, 'could not note the use of a key'));
    }
    return { id, organizationId };
  }
}

export const invalidKey = (): Error => new UnauthorizedException('Missing or invalid API key');

function toApiKey({
  id,
  name,
  prefix,
  createdBy,
  createdById,
  createdAt,
  lastUsedAt,
}: ApiKeyRow): ApiKey {
  return {
    id,
    name,
    prefix,
    createdBy: nameOf(createdBy ?? nobody),
    createdById,
    createdAt: createdAt.toISOString(),
    lastUsedAt: lastUsedAt?.toISOString() ?? null,
  };
}
