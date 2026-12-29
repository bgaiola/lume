import {
  createOrganizationRequestSchema,
  updateOrganizationRequestSchema,
  type AuthenticatedUser,
  type CreateOrganizationRequest,
  type Organization,
  type UpdateOrganizationRequest,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  UseGuards,
  type StreamableFile,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { jsonDownload } from '../../common/http/json-download';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ForWholeOffice } from '../../common/throttling/rate-limit.guard';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/caller.decorators';

import { OrganizationsService } from './organizations.service';
import { TeamService } from './team.service';

@Controller('organizations')
@UseGuards(AuthGuard)
export class OrganizationsController {
  constructor(
    private readonly orgs: OrganizationsService,
    private readonly team: TeamService,
  ) {}

  @Get('me')
  @ForWholeOffice()
  getMine(@CurrentUser() user: AuthenticatedUser): Promise<Organization> {
    return this.orgs.findById(this.team.companyOf(user));
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createOrganizationRequestSchema)) body: CreateOrganizationRequest,
  ): Promise<Organization> {
    return this.orgs.createFor(user.id, body);
  }

  @Patch('me')
  updateMine(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateOrganizationRequestSchema)) body: UpdateOrganizationRequest,
  ): Promise<Organization> {
    return this.orgs.update(user, body);
  }

  // Reads the whole history of a company. Nobody needs it more than now and then.
  @Throttle({ medium: { ttl: 60 * 60_000, limit: 10 } })
  @Get('me/export')
  async exportMine(@CurrentUser() user: AuthenticatedUser): Promise<StreamableFile> {
    return jsonDownload(await this.orgs.export(user), 'lume-empresa');
  }

  @Delete('me')
  closeMine(@CurrentUser() user: AuthenticatedUser): Promise<AuthenticatedUser> {
    return this.orgs.close(user);
  }
}
