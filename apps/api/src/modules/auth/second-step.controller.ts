import {
  turnOnSecondStepRequestSchema,
  withSecondStepRequestSchema,
  type AuthenticatedUser,
  type RecoveryCodesResponse,
  type SecondStepSetupResponse,
  type SecondStepState,
} from '@lume/protocol';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { type z } from 'zod';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { AuthGuard } from './auth.guard';
import { CurrentUser } from './caller.decorators';
import { SecondStepService } from './second-step.service';

/** Somebody's own second step, from their settings. */
@Controller('auth/second-step')
@UseGuards(AuthGuard)
export class SecondStepController {
  constructor(private readonly secondStep: SecondStepService) {}

  @Get()
  state(@CurrentUser() user: AuthenticatedUser): Promise<SecondStepState> {
    return this.secondStep.state(user.id);
  }

  @Post('setup')
  @HttpCode(HttpStatus.OK)
  setUp(@CurrentUser() user: AuthenticatedUser): SecondStepSetupResponse {
    return this.secondStep.setUp(user);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  async turnOn(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(turnOnSecondStepRequestSchema))
    { secret, ...written }: z.infer<typeof turnOnSecondStepRequestSchema>,
  ): Promise<RecoveryCodesResponse> {
    return { recoveryCodes: await this.secondStep.turnOn(user, secret, written) };
  }

  @Post('recovery-codes')
  @HttpCode(HttpStatus.OK)
  async renewRecoveryCodes(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(withSecondStepRequestSchema))
    written: z.infer<typeof withSecondStepRequestSchema>,
  ): Promise<RecoveryCodesResponse> {
    return { recoveryCodes: await this.secondStep.renewRecoveryCodes(user, written) };
  }

  @Post('off')
  @HttpCode(HttpStatus.NO_CONTENT)
  turnOff(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(withSecondStepRequestSchema))
    written: z.infer<typeof withSecondStepRequestSchema>,
  ): Promise<void> {
    return this.secondStep.turnOff(user, written);
  }
}
