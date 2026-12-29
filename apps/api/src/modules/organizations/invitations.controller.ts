import {
  createInvitationRequestSchema,
  type AuthenticatedUser,
  type CreateInvitationRequest,
  type Invitation,
  type InvitationPreview,
  type InvitationsResponse,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/caller.decorators';

import { InvitationsService } from './invitations.service';

/** The invitations a company has sent. */
@Controller('organizations/me/invitations')
@UseGuards(AuthGuard)
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser): Promise<InvitationsResponse> {
    return { invitations: await this.invitations.list(user) };
  }

  // Each one is a message in the mailbox of somebody who has not asked for it.
  @Throttle({ medium: { ttl: 60 * 60_000, limit: 60 } })
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createInvitationRequestSchema)) body: CreateInvitationRequest,
  ): Promise<Invitation> {
    return this.invitations.create(user, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  withdraw(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.invitations.withdraw(user, id);
  }
}

/** The page behind the link of one. */
@Controller('invitations')
export class ReceivedInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get(':token')
  preview(@Param('token') token: string): Promise<InvitationPreview> {
    return this.invitations.preview(token);
  }

  @Post(':token/accept')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Param('token') token: string,
  ): Promise<AuthenticatedUser> {
    return this.invitations.accept(user, token);
  }
}
