import {
  type AuthenticatedUser,
  type CreateInvitationRequest,
  type Invitation,
  type InvitationPreview,
} from '@lume/protocol';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma } from '@prisma/client';

import { type AppConfig } from '../../common/config/app.config';
import { digestOf, newSecret } from '../../common/crypto/secrets';
import { EmailService } from '../../common/email/email.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { nameOf, nobody, toAuthenticatedUser } from '../users/person';

import { holdTeam } from './team-lock';
import { TeamService } from './team.service';

const validDays = 7;
const mostWaiting = 50;

const withInviter = { invitedBy: { select: { name: true, email: true } } } as const;
type InvitationRow = Prisma.InvitationGetPayload<{ include: typeof withInviter }>;

/** The way into a company: a link in the mailbox of whoever is invited, for one use. */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly team: TeamService,
    private readonly email: EmailService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async list(user: AuthenticatedUser): Promise<Invitation[]> {
    const invitations = await this.prisma.invitation.findMany({
      where: { organizationId: this.team.companyRunBy(user), ...stillValid() },
      include: withInviter,
      orderBy: { createdAt: 'desc' },
    });
    return invitations.map(toInvitation);
  }

  /**
   * Invites an address, in place of an earlier invitation to the same one. It
   * says nothing about whether that person uses Lume somewhere else.
   */
  async create(
    user: AuthenticatedUser,
    { email, role, language }: CreateInvitationRequest,
  ): Promise<Invitation> {
    const token = newSecret();
    const { invitation, organizationName } = await this.team.change(
      user,
      async (tx, organizationId) => {
        if (await tx.user.findFirst({ where: { email, organizationId }, select: { id: true } })) {
          throw new ConflictException('Esa persona ya está en tu equipo.');
        }
        // An expired one would still take the place of its address.
        await tx.invitation.deleteMany({
          where: { organizationId, OR: [{ email }, { expiresAt: { lte: new Date() } }] },
        });
        if ((await tx.invitation.count({ where: { organizationId } })) >= mostWaiting) {
          throw new ConflictException(
            'Hay demasiadas invitaciones sin responder. Retira alguna antes de enviar otra.',
          );
        }
        const { organization, ...created } = await tx.invitation.create({
          data: {
            organizationId,
            email,
            role,
            digest: digestOf(token),
            invitedById: user.id,
            expiresAt: new Date(Date.now() + validDays * 24 * 60 * 60_000),
          },
          include: { ...withInviter, organization: { select: { name: true } } },
        });
        return { invitation: created, organizationName: organization.name };
      },
    );

    try {
      const panel = this.config.get('lumePublicUrl', { infer: true }).replace(/\/$/, '');
      await this.email.sendInvitation({
        to: email,
        language,
        url: `${panel}/invitacion/${token}`,
        company: organizationName,
        inviter: nameOf(user),
        days: validDays,
      });
    } catch (error) {
      // Nobody has its link, so nobody could ever use it.
      await this.prisma.invitation.deleteMany({ where: { id: invitation.id } });
      throw error;
    }
    return toInvitation(invitation);
  }

  async withdraw(user: AuthenticatedUser, id: string): Promise<void> {
    const organizationId = this.team.companyRunBy(user);
    const { count } = await this.prisma.invitation.deleteMany({ where: { id, organizationId } });
    if (!count) {
      throw notFound();
    }
  }

  /** What whoever has the link sees before accepting. */
  async preview(token: string): Promise<InvitationPreview> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { digest: digestOf(token), ...stillValid() },
      include: { ...withInviter, organization: { select: { name: true } } },
    });
    if (!invitation) {
      throw notFound();
    }
    const { organization, invitedBy, email, role } = invitation;
    return {
      organizationName: organization.name,
      invitedBy: nameOf(invitedBy ?? nobody),
      email,
      role,
    };
  }

  /** Joins the company: only the person who was invited, and only without another one. */
  async accept(user: AuthenticatedUser, token: string): Promise<AuthenticatedUser> {
    const where = { digest: digestOf(token), ...stillValid() };
    return this.prisma.$transaction(async (tx) => {
      const seen = await tx.invitation.findUnique({ where });
      if (seen) {
        await holdTeam(tx, seen.organizationId);
      }
      // Again, now that nobody can use or withdraw it meanwhile.
      const invitation = seen && (await tx.invitation.findUnique({ where }));
      if (!invitation) {
        throw notFound();
      }
      if (invitation.email !== user.email) {
        throw new ForbiddenException(
          'Esta invitación es para otra dirección de correo. Entra con la dirección que la recibió.',
        );
      }
      const { organizationId, role } = invitation;
      const { count } = await tx.user.updateMany({
        where: { id: user.id, organizationId: null },
        data: { organizationId, role },
      });
      if (!count) {
        throw new ConflictException(
          'Ya perteneces a una empresa. Para aceptar esta invitación, antes tienes que salir de ella, o deshacerla si no hay nadie más.',
        );
      }
      // Its program may have named them before. From now on they are one of its
      // people in those sessions too: by their own name, and only while they are.
      await tx.session.updateMany({
        where: { hostUserId: user.id, organizationId, hostName: { not: null } },
        data: { hostName: null },
      });
      await tx.invitation.delete({ where: { id: invitation.id } });
      return toAuthenticatedUser(await tx.user.findUniqueOrThrow({ where: { id: user.id } }));
    });
  }
}

const stillValid = () => ({ expiresAt: { gt: new Date() } });

const notFound = (): Error => new NotFoundException('Invitation not found');

function toInvitation({
  id,
  email,
  role,
  invitedBy,
  createdAt,
  expiresAt,
}: InvitationRow): Invitation {
  return {
    id,
    email,
    role,
    invitedBy: nameOf(invitedBy ?? nobody),
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}
