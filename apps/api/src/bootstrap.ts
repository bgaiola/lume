import { type NestApplicationOptions } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module';
import { type AppConfig } from './common/config/app.config';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { refuseNulInUrl, storable } from './common/http/storable-text';

/**
 * The API, ready to listen. Production and the tests both start here, so the
 * tests go through the same prefix, headers, limits and errors as a customer.
 */
export async function createApp(
  options: NestApplicationOptions = {},
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
    ...options,
  });

  app.useLogger(app.get(Logger));

  const config = app.get<ConfigService<AppConfig, true>>(ConfigService);

  // Security headers. `contentSecurityPolicy` is off because this process
  // only serves JSON: the CSP that matters belongs to the two Vite apps.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));

  // What is answered here is about people, and some of it opens a session.
  // None of it belongs in the cache of a browser, or of anything on the way.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.enableCors({
    origin: config.get('apiCorsOrigins', { infer: true }),
    credentials: true,
  });

  // Only JSON, as the contract says. A form of another site needs no permission to be sent here.
  app.useBodyParser('json', { reviver: storable });
  app.use(refuseNulInUrl);

  // Trust the proxy in front of us (Cloudflare tunnel) so the rate limiter
  // buckets by the real client IP instead of lumping every request together.
  app.set('trust proxy', 1);

  // Validation runs per route via `new ZodValidationPipe(schema)` rather
  // than the default NestJS ValidationPipe (which would force a runtime
  // dependency on class-validator). See common/pipes/zod-validation.pipe.ts.
  app.useGlobalFilters(new AllExceptionsFilter());
  app.setGlobalPrefix('v1', { exclude: ['health'] });

  app.enableShutdownHooks();
  return app;
}
