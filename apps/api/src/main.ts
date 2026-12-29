import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { createApp } from './bootstrap';
import { type AppConfig } from './common/config/app.config';

async function main(): Promise<void> {
  const app = await createApp();
  const config = app.get<ConfigService<AppConfig, true>>(ConfigService);
  await app.listen(config.get('apiPort', { infer: true }));

  const url = await app.getUrl();
  // eslint-disable-next-line no-console
  console.warn(`[lume-api] listening on ${url}`);
}

void main();
