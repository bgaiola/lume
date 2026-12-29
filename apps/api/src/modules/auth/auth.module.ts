import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { type AppConfig } from '../../common/config/app.config';
import { EmailModule } from '../../common/email/email.module';

import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { LoginCookieService } from './login-cookie.service';
import { MagicLinkService } from './magic-link.service';
import { SecondStepController } from './second-step.controller';
import { SecondStepService } from './second-step.service';
import { SignInsService } from './sign-ins.service';
import { TokensService } from './tokens.service';

@Module({
  imports: [
    EmailModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => ({
        secret: config.get('jwtSecret', { infer: true }),
        // No default duration: whoever signs a token has to say when it ends.
        signOptions: { algorithm: 'HS256', issuer: 'lume-api' },
        verifyOptions: { algorithms: ['HS256'], issuer: 'lume-api' },
      }),
    }),
  ],
  controllers: [AuthController, SecondStepController],
  providers: [
    AuthGuard,
    AuthService,
    LoginCookieService,
    MagicLinkService,
    SecondStepService,
    SignInsService,
    TokensService,
  ],
  exports: [AuthGuard, SecondStepService, SignInsService, TokensService],
})
export class AuthModule {}
