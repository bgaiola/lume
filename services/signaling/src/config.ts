import { z } from 'zod';

import { type PresenceTimings } from './handlers';

/**
 * Strongly-typed runtime configuration for the signaling service.
 *
 * Validated at boot. The signaling service shares JWT secrets with the API
 * so it can verify both host access tokens and client join tokens without
 * round-tripping back to apps/api.
 */
const developmentSecret = 'dev_signaling_webhook_secret_change_me';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  // Same as the API: the platform tells us where to listen via PORT.
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SIGNALING_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  SIGNALING_CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 chars'),
  // Where to report that a room emptied, so the API can close the session.
  LUME_API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  SIGNALING_WEBHOOK_SECRET: z.string().min(16).default(developmentSecret),
  // How long somebody whose connection dropped may take to come back.
  SIGNALING_GRACE_SECONDS: z.coerce.number().min(0.1).max(600).default(90),
  // How long a session nobody is connected to stays open.
  SIGNALING_EMPTY_ROOM_MINUTES: z.coerce.number().min(0.01).max(120).default(10),
  // How many connections one address may have. An office at full speed stays well below.
  SIGNALING_CONNECTIONS_PER_ADDRESS: z.coerce.number().int().min(1).default(200),
  // What is running, for whoever checks a deployment.
  LUME_RELEASE: z.string().max(80).default('development'),
});

export interface SignalingConfig {
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  port: number;
  corsOrigins: string[];
  jwtSecret: string;
  apiBaseUrl: string;
  webhookSecret: string;
  timings: PresenceTimings;
  connectionsPerAddress: number;
  release: string;
}

export function loadConfig(): SignalingConfig {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid signaling environment configuration:\n${issues}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === 'production') {
    // Anybody can read the example values in this repository. A service that
    // started with them would accept tokens signed by anybody.
    const unset = (['JWT_SECRET', 'SIGNALING_WEBHOOK_SECRET'] as const).filter(
      (name) =>
        env[name] === developmentSecret || /(replace|change)[_-]?me|^dev[_-]/i.test(env[name]),
    );
    if (unset.length > 0) {
      throw new Error(
        `Invalid signaling environment configuration:\n  - ${unset.join(', ')}: still an example value`,
      );
    }
  }
  return {
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    port: env.PORT ?? env.SIGNALING_PORT,
    corsOrigins: env.SIGNALING_CORS_ORIGINS.split(',')
      .concat(
        ['lume://app', 'tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'],
        env.NODE_ENV === 'development' ? ['http://localhost:5175'] : [],
      )
      .map((s) => s.trim())
      .filter(Boolean),
    jwtSecret: env.JWT_SECRET,
    apiBaseUrl: env.LUME_API_PUBLIC_URL,
    webhookSecret: env.SIGNALING_WEBHOOK_SECRET,
    timings: {
      graceMs: env.SIGNALING_GRACE_SECONDS * 1000,
      emptyRoomMs: env.SIGNALING_EMPTY_ROOM_MINUTES * 60_000,
    },
    connectionsPerAddress: env.SIGNALING_CONNECTIONS_PER_ADDRESS,
    release: env.LUME_RELEASE,
  };
}
