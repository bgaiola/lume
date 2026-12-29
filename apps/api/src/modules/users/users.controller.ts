import {
  updateMeRequestSchema,
  type AuthenticatedUser,
  type UpdateMeRequest,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  UseGuards,
  type StreamableFile,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { jsonDownload } from '../../common/http/json-download';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ForWholeOffice } from '../../common/throttling/rate-limit.guard';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentSignIn, CurrentUser } from '../auth/caller.decorators';

import { UsersService } from './users.service';

@Controller('users')
@UseGuards(AuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ForWholeOffice()
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  @Patch('me')
  updateMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateMeRequestSchema)) body: UpdateMeRequest,
  ): Promise<AuthenticatedUser> {
    return this.users.rename(user.id, body);
  }

  // Reads the whole history of somebody. Nobody needs it more than now and then.
  @Throttle({ medium: { ttl: 60 * 60_000, limit: 10 } })
  @Get('me/export')
  async export(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentSignIn() signInId: string | null,
  ): Promise<StreamableFile> {
    return jsonDownload(await this.users.export(user, signInId), 'lume');
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  erase(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    return this.users.erase(user.id);
  }
}
