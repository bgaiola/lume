import {
  emailCodeRequestSchema,
  magicLinkCallbackRequestSchema,
  requestMagicLinkRequestSchema,
  secondStepRequestSchema,
  type AuthSession,
  type AuthenticatedUser,
  type EmailCodeRequest,
  type LoginDevicesResponse,
  type MagicLinkCallbackRequest,
  type RequestMagicLinkRequest,
  type RequestMagicLinkResponse,
  type SignInResponse,
} from '@lume/protocol';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { type z } from 'zod';

import { digestOf } from '../../common/crypto/secrets';
import { timingSafeEqualString } from '../../common/crypto/timing-safe-equal';
import { bearerToken } from '../../common/http/bearer';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ForWholeOffice } from '../../common/throttling/rate-limit.guard';

import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { CurrentSignIn, CurrentUser } from './caller.decorators';
import { describeDevice } from './device-description';
import { LoginCookieService } from './login-cookie.service';
import { SecondStepService } from './second-step.service';
import { SignInsService } from './sign-ins.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly signIns: SignInsService,
    private readonly secondStep: SecondStepService,
    private readonly cookie: LoginCookieService,
  ) {}

  /**
   * Request a magic-link email. The response is intentionally constant
   * so an attacker cannot probe which emails are registered.
   */
  @Post('magic-link')
  @HttpCode(HttpStatus.OK)
  async requestMagicLink(
    @Body(new ZodValidationPipe(requestMagicLinkRequestSchema))
    body: RequestMagicLinkRequest,
  ): Promise<RequestMagicLinkResponse> {
    await this.auth.requestAccess(body);
    return { ok: true, emailSent: true };
  }

  /** Exchange a magic-link token for an authenticated session. */
  @Post('magic-link/callback')
  @HttpCode(HttpStatus.OK)
  async magicLinkCallback(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodValidationPipe(magicLinkCallbackRequestSchema)) body: MagicLinkCallbackRequest,
  ): Promise<SignInResponse> {
    // Otherwise a page could sign its visitors in as somebody it chose, and read what they do.
    this.cookie.refuseOtherSites(req);
    const user = await this.auth.completeMagicLink(body.token);
    return this.enterOrAsk(req, res, user.id);
  }

  @Post('email-code')
  @HttpCode(HttpStatus.OK)
  async emailCode(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodValidationPipe(emailCodeRequestSchema)) body: EmailCodeRequest,
  ): Promise<SignInResponse> {
    this.cookie.refuseOtherSites(req);
    const user = await this.auth.completeEmailCode(body);
    return this.enterOrAsk(req, res, user.id);
  }

  /** The other half, for whoever also needs a code from their phone. */
  @Post('second-step/enter')
  @HttpCode(HttpStatus.OK)
  async enterWithSecondStep(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodValidationPipe(secondStepRequestSchema))
    { ticket, ...written }: z.infer<typeof secondStepRequestSchema>,
  ): Promise<AuthSession> {
    this.cookie.refuseOtherSites(req);
    return this.enter(req, res, await this.secondStep.complete(ticket, written));
  }

  @Get('me')
  @ForWholeOffice()
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  /**
   * A new token for somebody already signed in: with the one they still have,
   * or with the cookie. The token goes first, so that two people in two tabs of
   * one browser each stay who they were.
   */
  @Post('refresh')
  @ForWholeOffice()
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    this.cookie.refuseOtherSites(req);
    const secret = this.cookie.read(req);

    const token = bearerToken(req);
    const person = token ? await this.signIns.personOf(token) : null;
    const renewed = person && (await this.signIns.renew({ id: person.signInId }));
    if (renewed) {
      if (secret && timingSafeEqualString(digestOf(secret), renewed.digest)) {
        this.cookie.set(res, secret, renewed.expiresAt);
      }
      return renewed.session;
    }

    if (secret) {
      if (!this.cookie.isOurs(req)) {
        throw new ForbiddenException('Origin not allowed');
      }
      const byCookie = await this.signIns.renew({ digest: digestOf(secret) });
      if (byCookie) {
        this.cookie.set(res, secret, byCookie.expiresAt);
        return byCookie.session;
      }
    }
    this.cookie.clear(res);
    throw new UnauthorizedException('Not signed in');
  }

  /** Always 204: whoever wants out is out, whatever they had left. */
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    if (this.cookie.isAnotherSite(req)) {
      return;
    }
    const [token, secret] = [bearerToken(req), this.cookie.read(req)];
    if (token) {
      await this.signIns.closeByToken(token);
    }
    if (secret) {
      await this.signIns.close({ digest: digestOf(secret) });
    }
    this.cookie.clear(res);
  }

  @Get('devices')
  @UseGuards(AuthGuard)
  async devices(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentSignIn() current: string,
  ): Promise<LoginDevicesResponse> {
    return { devices: await this.signIns.devices(user.id, current) };
  }

  /** Signs out everywhere but here. */
  @Delete('devices')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async closeOthers(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentSignIn() current: string,
  ): Promise<void> {
    await this.signIns.close({ userId: user.id, id: { not: current } });
  }

  @Delete('devices/:id')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async closeOne(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    if (!(await this.signIns.close({ id, userId: user.id }))) {
      throw new NotFoundException('Device not found');
    }
  }

  private async enterOrAsk(req: Request, res: Response, userId: string): Promise<SignInResponse> {
    const ticket = await this.secondStep.ticketFor(userId);
    return ticket ? { secondStep: ticket } : this.enter(req, res, userId);
  }

  private async enter(req: Request, res: Response, userId: string): Promise<AuthSession> {
    const { session, secret, expiresAt } = await this.signIns.open(userId, describeDevice(req));
    const previous = this.cookie.read(req);
    if (previous) {
      // The same browser again. Its earlier entry in the list of devices would be nobody's.
      await this.signIns.close({ userId, digest: digestOf(previous) });
    }
    this.cookie.set(res, secret, expiresAt);
    return session;
  }
}
