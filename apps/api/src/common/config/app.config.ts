import { z } from 'zod';

const devTurnPassword = 'lume_dev_turn_password';
/** Values written in this repository or left for somebody to replace. */
const developmentValue = /(^|[_-])dev[_-]|change[_-]?me|replace[_-]?me|placeholder|example/i;
const isRealSecret = (value: string): boolean =>
  !developmentValue.test(value) && new Set(value).size > 5;

/** Such as `15m` or `8h`. */
const duration = z.templateLiteral([z.number().int().positive(), z.enum(['s', 'm', 'h', 'd'])]);

/** An empty line in an env file means the same as no line. */
const optionalUrl = z.preprocess((value) => value || undefined, z.string().url().optional());

/**
 * Strongly-typed application configuration.
 *
 * Every variable consumed by the API is declared here. The Zod schema
 * validates `process.env` at boot time, so a missing or malformed value
 * fails fast rather than crashing later in a request handler.
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    // Which build is running. The health check repeats it, so a deploy can be verified.
    LUME_RELEASE: z.string().default('dev'),

    // Render (and most PaaS) inject the port to bind on as PORT and route
    // traffic to it. Binding to our own API_PORT there means the health check
    // never passes and the deploy is rolled back with no obvious reason.
    PORT: z.coerce.number().int().min(1).max(65535).optional(),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    API_CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174'),
    // Multiplies every rate limit. Only for test machines, where one address does it all.
    RATE_LIMIT_FACTOR: z.coerce.number().positive().default(1),

    LUME_PUBLIC_URL: z.string().url().default('http://localhost:5173'),
    LUME_CLIENT_PUBLIC_URL: z.string().url().default('http://localhost:5174'),
    LUME_API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
    LUME_SIGNALING_PUBLIC_URL: z.string().default('ws://localhost:3001'),
    // Where this service reaches signaling. Without it, the public address.
    SIGNALING_INTERNAL_URL: optionalUrl,

    DATABASE_URL: z.string().url(),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 chars'),
    JWT_ACCESS_TTL: duration.default('8h'),

    MAGIC_LINK_SECRET: z.string().min(32, 'MAGIC_LINK_SECRET must be at least 32 chars'),
    MAGIC_LINK_TTL: duration.default('15m'),
    // `invite`: only people already here, or invited, can come in.
    SIGNUP_MODE: z.enum(['open', 'invite']).default('open'),

    RESEND_API_KEY: z.string().default(''),
    RESEND_BASE_URL: z.string().url().default('https://api.resend.com'),
    EMAIL_FROM: z.string().default('Lume <acceso@lumeapp.es>'),
    EMAIL_REPLY_TO: z.string().default('info@prosolid3d.com'),

    TURN_URL: z.string().default('turn:localhost:3478'),
    TURN_USERNAME: z.string().default('lume'),
    TURN_PASSWORD: z.string().default(devTurnPassword),
    STUN_URLS: z.string().default('stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302'),

    // Cloudflare Calls TURN. When both vars are present, the API mints a
    // fresh ICE-server config per person and session, and ignores the static
    // TURN_URL / TURN_USERNAME / TURN_PASSWORD above. Production setting;
    // leave empty in dev to use the local coturn.
    CLOUDFLARE_TURN_TOKEN_ID: z.string().default(''),
    CLOUDFLARE_TURN_API_TOKEN: z.string().default(''),
    // A floor. The credentials always last as long as the session can: when
    // they ran out before it did, a reconnection had no relay to go through.
    CLOUDFLARE_TURN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),

    // How long a freshly created session stays joinable before it goes stale.
    SESSION_PENDING_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    // Ceiling for an established session, so an abandoned tab cannot hold a
    // room (and TURN budget) open forever.
    SESSION_MAX_DURATION_MINUTES: z.coerce.number().int().min(5).max(1440).default(240),
    // How long the history is kept.
    SESSION_RETENTION_MONTHS: z.coerce.number().int().min(1).max(120).default(24),
    // Shared secret between this service and signaling, presented in both
    // directions: a room emptied, a session ended.
    SIGNALING_WEBHOOK_SECRET: z.string().min(16).default('dev_signaling_webhook_secret_change_me'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') {
      return;
    }
    // Names the variable, never its value: this ends up in a deploy log.
    const refuse = (name: keyof typeof env, message: string): void => {
      ctx.addIssue({ code: 'custom', path: [name], message });
    };
    const secrets = ['JWT_SECRET', 'MAGIC_LINK_SECRET', 'SIGNALING_WEBHOOK_SECRET'] as const;
    secrets.forEach((name, index) => {
      if (!isRealSecret(env[name])) {
        refuse(name, 'still has a development value. Generate one with: openssl rand -hex 32');
      }
      const twin = secrets.slice(0, index).find((other) => env[other] === env[name]);
      if (twin) {
        refuse(name, `must not be the same secret as ${twin}`);
      }
    });
    const cloudflareTurn = env.CLOUDFLARE_TURN_TOKEN_ID && env.CLOUDFLARE_TURN_API_TOKEN;
    if (!cloudflareTurn && ['', devTurnPassword].includes(env.TURN_PASSWORD)) {
      refuse('TURN_PASSWORD', 'still has the development value and Cloudflare TURN is not set up');
    }
    if (env.RATE_LIMIT_FACTOR !== 1) {
      refuse('RATE_LIMIT_FACTOR', 'must be 1 in production');
    }
  });

export type Env = z.infer<typeof envSchema>;

export interface AppConfig {
  nodeEnv: Env['NODE_ENV'];
  logLevel: Env['LOG_LEVEL'];
  release: string;

  apiPort: number;
  apiCorsOrigins: string[];
  rateLimitFactor: number;

  lumePublicUrl: string;
  lumeClientPublicUrl: string;
  lumeApiPublicUrl: string;
  lumeSignalingPublicUrl: string;
  signalingInternalUrl: string;

  databaseUrl: string;

  jwtSecret: string;
  jwtAccessTtl: Env['JWT_ACCESS_TTL'];

  magicLinkSecret: string;
  magicLinkTtl: Env['MAGIC_LINK_TTL'];
  signupMode: Env['SIGNUP_MODE'];

  resendApiKey: string;
  resendBaseUrl: string;
  emailFrom: string;
  emailReplyTo: string;

  turnUrl: string;
  turnUsername: string;
  turnPassword: string;
  stunUrls: string[];

  cloudflareTurnTokenId: string;
  cloudflareTurnApiToken: string;
  cloudflareTurnTtlSeconds: number;

  sessionPendingTtlMinutes: number;
  sessionMaxDurationMinutes: number;
  sessionRetentionMonths: number;
  signalingWebhookSecret: string;
}

/** Where the installed application says it comes from. */
export const nativeAppOrigins = [
  'lume://app',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
];

/**
 * NestJS ConfigModule loader. Returning a single namespaced object keeps
 * `ConfigService.get('apiPort')` strongly typed via the `AppConfig` shape.
 */
export const appConfigLoader = (): AppConfig => {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env = parsed.data;
  return {
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    release: env.LUME_RELEASE,

    apiPort: env.PORT ?? env.API_PORT,
    apiCorsOrigins: [
      ...list(env.API_CORS_ORIGINS),
      ...nativeAppOrigins,
      ...(env.NODE_ENV === 'development' ? ['http://localhost:5175'] : []),
    ],
    rateLimitFactor: env.RATE_LIMIT_FACTOR,

    lumePublicUrl: env.LUME_PUBLIC_URL,
    lumeClientPublicUrl: env.LUME_CLIENT_PUBLIC_URL,
    lumeApiPublicUrl: env.LUME_API_PUBLIC_URL,
    lumeSignalingPublicUrl: env.LUME_SIGNALING_PUBLIC_URL,
    signalingInternalUrl: (env.SIGNALING_INTERNAL_URL ?? env.LUME_SIGNALING_PUBLIC_URL)
      .replace(/^ws/, 'http')
      .replace(/\/+$/, ''),

    databaseUrl: env.DATABASE_URL,

    jwtSecret: env.JWT_SECRET,
    jwtAccessTtl: env.JWT_ACCESS_TTL,

    magicLinkSecret: env.MAGIC_LINK_SECRET,
    magicLinkTtl: env.MAGIC_LINK_TTL,
    signupMode: env.SIGNUP_MODE,

    resendApiKey: env.RESEND_API_KEY,
    resendBaseUrl: env.RESEND_BASE_URL,
    emailFrom: env.EMAIL_FROM,
    emailReplyTo: env.EMAIL_REPLY_TO,

    turnUrl: env.TURN_URL,
    turnUsername: env.TURN_USERNAME,
    turnPassword: env.TURN_PASSWORD,
    stunUrls: list(env.STUN_URLS),

    cloudflareTurnTokenId: env.CLOUDFLARE_TURN_TOKEN_ID,
    cloudflareTurnApiToken: env.CLOUDFLARE_TURN_API_TOKEN,
    cloudflareTurnTtlSeconds: env.CLOUDFLARE_TURN_TTL_SECONDS,

    sessionPendingTtlMinutes: env.SESSION_PENDING_TTL_MINUTES,
    sessionMaxDurationMinutes: env.SESSION_MAX_DURATION_MINUTES,
    sessionRetentionMonths: env.SESSION_RETENTION_MONTHS,
    signalingWebhookSecret: env.SIGNALING_WEBHOOK_SECRET,
  };
};

function list(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}
