import { loadConfig } from './config';
import { loadEnv } from './load-env';
import { createLogger } from './logger';
import { createSignalingServer } from './server';
import { createSessionReporter } from './session-reporter';

loadEnv();

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config);
  const reporter = createSessionReporter(
    config.apiBaseUrl,
    config.webhookSecret,
    log.child({ component: 'session-reporter' }),
  );
  const server = createSignalingServer(config, log, reporter);
  const port = await server.listen(config.port);
  log.info({ port, corsOrigins: config.corsOrigins }, 'lume-signaling listening');

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    log.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 5_000).unref();
    void server.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error('lume-signaling bootstrap failed', err);
  process.exit(1);
});
