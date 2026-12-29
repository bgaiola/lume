import {
  resetSecondStepRequestSchema,
  updateMemberRequestSchema,
  type AuthenticatedUser,
  type Member,
  type MembersResponse,
  type UpdateMemberRequest,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { type z } from 'zod';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/caller.decorators';

import { MembersService } from './members.service';

@Controller('organizations/me/members')
@UseGuards(AuthGuard)
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser): Promise<MembersResponse> {
    return { members: await this.members.list(user) };
  }

  @Patch(':userId')
  setRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') memberId: string,
    @Body(new ZodValidationPipe(updateMemberRequestSchema)) { role }: UpdateMemberRequest,
  ): Promise<Member> {
    return this.members.setRole(user, memberId, role);
  }

  /** For somebody who has lost their phone and their recovery codes. */
  @Post(':userId/second-step/off')
  @HttpCode(HttpStatus.NO_CONTENT)
  resetSecondStep(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') memberId: string,
    @Body(new ZodValidationPipe(resetSecondStepRequestSchema))
    { language }: z.infer<typeof resetSecondStepRequestSchema>,
  ): Promise<void> {
    return this.members.resetSecondStep(user, memberId, language);
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('userId') memberId: string): Promise<void> {
    return this.members.remove(user, memberId);
  }
}
