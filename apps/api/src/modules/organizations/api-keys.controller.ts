import {
  createApiKeyRequestSchema,
  type ApiKeysResponse,
  type AuthenticatedUser,
  type CreateApiKeyRequest,
  type CreateApiKeyResponse,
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

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/caller.decorators';

import { ApiKeysService } from './api-keys.service';

@Controller('organizations/me/api-keys')
@UseGuards(AuthGuard)
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser): Promise<ApiKeysResponse> {
    return { apiKeys: await this.apiKeys.list(user) };
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createApiKeyRequestSchema)) body: CreateApiKeyRequest,
  ): Promise<CreateApiKeyResponse> {
    return this.apiKeys.create(user, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.apiKeys.remove(user, id);
  }
}
