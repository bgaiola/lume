import {
  connectCreateSessionRequestSchema,
  connectListSessionsQuerySchema,
  type ConnectCreateSessionRequest,
  type ConnectCreateSessionResponse,
  type ConnectListSessionsQuery,
  type ConnectListSessionsResponse,
  type ConnectSessionResponse,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { IdempotencyKey } from '../../common/http/idempotency-key';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CountsByCaller } from '../../common/throttling/rate-limit.guard';
import { type KnownKey } from '../organizations/api-keys.service';

import { ApiKeyGuard, CurrentKey } from './api-key.guard';
import { ConnectService } from './connect.service';

/** For the programs of a company: an ERP that opens a session from a ticket. */
@Controller('connect/sessions')
@CountsByCaller(true)
@Throttle({ short: { ttl: 1_000, limit: 10 }, medium: { ttl: 60_000, limit: 300 } })
@UseGuards(ApiKeyGuard)
export class ConnectController {
  constructor(private readonly connect: ConnectService) {}

  @Post()
  create(
    @CurrentKey() key: KnownKey,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(connectCreateSessionRequestSchema))
    body: ConnectCreateSessionRequest,
  ): Promise<ConnectCreateSessionResponse> {
    return this.connect.create(key, body, idempotencyKey);
  }

  @Get()
  list(
    @CurrentKey() key: KnownKey,
    @Query(new ZodValidationPipe(connectListSessionsQuerySchema)) query: ConnectListSessionsQuery,
  ): Promise<ConnectListSessionsResponse> {
    return this.connect.list(key, query);
  }

  @Get(':id')
  get(@CurrentKey() key: KnownKey, @Param('id') id: string): Promise<ConnectSessionResponse> {
    return this.connect.get(key, id);
  }

  @Post(':id/end')
  @HttpCode(HttpStatus.OK)
  end(@CurrentKey() key: KnownKey, @Param('id') id: string): Promise<ConnectSessionResponse> {
    return this.connect.end(key, id);
  }

  /** The earlier link was lost, or the technician changed computer. */
  @Post(':id/technician-link')
  @HttpCode(HttpStatus.OK)
  technicianLink(
    @CurrentKey() key: KnownKey,
    @Param('id') id: string,
  ): Promise<ConnectCreateSessionResponse> {
    return this.connect.technicianLink(key, id);
  }
}
