const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const {
  apiErrorSchema,
  authSessionSchema,
  authenticatedUserSchema,
  connectCreateSessionResponseSchema,
  createApiKeyResponseSchema,
  createSessionResponseSchema,
  invitationSchema,
  joinSessionResponseSchema,
  memberSchema,
  organizationSchema,
  recoveryCodesResponseSchema,
  requestMagicLinkResponseSchema,
  secondStepSetupResponseSchema,
} = require('@lume/protocol');

const { createDatabase } = require('./database.cjs');
const { startMail, startSignaling } = require('./servers.cjs');

const panel = 'http://panel.lume.test';
const customers = 'http://soporte.lume.test';

const secret = () => randomBytes(32).toString('hex');
const newEmail = (name = 'persona') => `${name}-${randomBytes(5).toString('hex')}@example.invalid`;

/** Somebody as a program names them. */
const technician = (email = newEmail('erp')) => ({ email, name: 'Técnico del ERP' });
/** What the link of a technician opens the session with. */
const passOf = ({ technicianUrl }) => new URL(technicianUrl).hash.replace('#acceso=', '');

/** What a token says, without checking it. */
const contents = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));

/** Everything the API reads, so that neither the shell nor a local .env decides a result. */
function environment({ database, mail, signaling }) {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'fatal',
    LUME_RELEASE: 'test-release',
    PORT: undefined,
    API_PORT: '3000',
    API_CORS_ORIGINS: `${panel},${customers}`,
    RATE_LIMIT_FACTOR: '10000',
    LUME_PUBLIC_URL: panel,
    LUME_CLIENT_PUBLIC_URL: customers,
    LUME_API_PUBLIC_URL: 'http://api.lume.test',
    LUME_SIGNALING_PUBLIC_URL: 'wss://signaling.lume.test',
    SIGNALING_INTERNAL_URL: signaling.url,
    DATABASE_URL: database.url,
    JWT_SECRET: secret(),
    JWT_ACCESS_TTL: '8h',
    MAGIC_LINK_SECRET: secret(),
    MAGIC_LINK_TTL: '15m',
    SIGNUP_MODE: 'open',
    RESEND_API_KEY: 're_test',
    RESEND_BASE_URL: mail.url,
    EMAIL_FROM: 'Lume <acceso@lumeapp.es>',
    EMAIL_REPLY_TO: 'soporte@lumeapp.es',
    TURN_URL: 'turn:relay.lume.test:3478',
    TURN_USERNAME: 'lume',
    TURN_PASSWORD: 'a-relay-password-for-tests',
    STUN_URLS: 'stun:relay.lume.test:3478',
    CLOUDFLARE_TURN_TOKEN_ID: '',
    CLOUDFLARE_TURN_API_TOKEN: '',
    CLOUDFLARE_TURN_TTL_SECONDS: '3600',
    SESSION_PENDING_TTL_MINUTES: '15',
    SESSION_MAX_DURATION_MINUTES: '240',
    SESSION_RETENTION_MONTHS: '24',
    SIGNALING_WEBHOOK_SECRET: secret(),
  };
}

// The mail library reads its address once, when it is loaded.
let sharedMail;

/** The real application, on a port and a database of its own. */
async function startApi({ env = {}, database: existing } = {}) {
  sharedMail ??= startMail();
  const [database, mail, signaling] = await Promise.all([
    existing ?? createDatabase(),
    sharedMail,
    startSignaling(),
  ]);
  const settings = { ...environment({ database, mail, signaling }), ...env };
  for (const [name, value] of Object.entries(settings)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  const { createApp } = require('../../dist/bootstrap');
  const { PrismaService } = require('../../dist/common/prisma/prisma.service');
  let app;
  try {
    app = await createApp({ abortOnError: false });
    await app.listen(0, '127.0.0.1');
  } catch (error) {
    await app?.close();
    if (!existing) {
      await database.drop();
    }
    throw error;
  }
  const origin = (await app.getUrl()).replace('[::1]', '127.0.0.1');

  /**
   * One request, with its answer checked against the contract: exactly those
   * fields, so nothing extra leaves either. Failures have to be an ApiError.
   */
  async function send(method, path, options = {}) {
    const { token, cookie, body, headers = {}, status = 200, schema } = options;
    const response = await fetch(origin + (path === '/health' ? path : `/v1${path}`), {
      method,
      redirect: 'manual',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const answer = text ? JSON.parse(text) : undefined;
    const expected = [status].flat();
    assert.ok(
      expected.includes(response.status),
      `${method} ${path} answered ${response.status} and not ${expected.join(' or ')}: ${text}`,
    );
    assert.equal(response.headers.get('cache-control'), 'no-store', 'nothing stays in a browser');
    if (response.status >= 400) {
      assert.deepEqual(apiErrorSchema.parse(answer), answer);
      assert.equal(answer.statusCode, response.status);
      if (response.status === 409) {
        // The panel shows these as they are.
        assert.doesNotMatch(answer.message, /\b(?:the|this|is|been|already|long|you)\b/i);
      }
    } else if (response.status === 204) {
      assert.equal(answer, undefined);
    } else {
      assert.ok('schema' in options, `${method} ${path}: say which contract the answer follows`);
      if (schema) {
        assert.deepEqual(schema.parse(answer), answer);
      }
    }
    return { status: response.status, headers: response.headers, body: answer };
  }
  const only = (method) => async (path, options) => (await send(method, path, options)).body;

  const api = {
    app,
    origin,
    mail,
    signaling,
    database,
    settings,
    prisma: app.get(PrismaService),
    readAccessMail,
    send,
    get: only('GET'),
    post: only('POST'),
    patch: only('PATCH'),
    delete: only('DELETE'),
    sign: (payload, options = {}) => {
      const { JwtService } = require('@nestjs/jwt');
      return app.get(JwtService).signAsync(payload, { expiresIn: '1h', ...options });
    },

    /** Asks for the access message and reads it. */
    async askToEnter(email) {
      await api.post('/auth/magic-link', {
        body: { email },
        schema: requestMagicLinkResponseSchema,
      });
      return readAccessMail(mail.to(email).at(-1));
    },
    async signIn(email = newEmail(), headers = {}) {
      const { code } = await api.askToEnter(email);
      const { body, headers: received } = await send('POST', '/auth/email-code', {
        body: { email, code },
        headers,
        schema: authSessionSchema,
      });
      return {
        email,
        user: body.user,
        token: body.accessToken,
        cookie: received.get('set-cookie').split(';')[0],
      };
    },
    /** Somebody who has just opened a company, and so owns it. */
    async company(name = 'Empresa') {
      const owner = await api.signIn(newEmail('propietaria'));
      const organization = await api.post('/organizations', {
        token: owner.token,
        body: { name },
        status: 201,
        schema: organizationSchema,
      });
      return { ...owner, organization };
    },
    /** Joins the way people do: invited by e-mail, and accepting. */
    async member(owner, role = 'TECHNICIAN', email = newEmail(role.toLowerCase())) {
      await api.post('/organizations/me/invitations', {
        token: owner.token,
        body: { email, role: role === 'OWNER' ? 'ADMIN' : role },
        status: 201,
        schema: invitationSchema,
      });
      const invitation = invitationToken(mail.to(email).at(-1));
      const person = await api.signIn(email);
      const user = await api.post(`/invitations/${invitation}/accept`, {
        token: person.token,
        schema: authenticatedUserSchema,
      });
      if (role === 'OWNER') {
        await api.patch(`/organizations/me/members/${user.id}`, {
          token: owner.token,
          body: { role },
          schema: memberSchema,
        });
      }
      return { ...person, user: { ...user, role } };
    },
    /** Turns the second step on. Answers what their phone and their paper have. */
    async turnOnSecondStep({ token, user }) {
      const { codeAt } = require('../../dist/common/crypto/one-time-codes');
      const now = () => Math.floor(Date.now() / 30_000);
      const { secret, uri } = await api.post('/auth/second-step/setup', {
        token,
        schema: secondStepSetupResponseSchema,
      });
      const { recoveryCodes } = await api.post('/auth/second-step', {
        token,
        body: { secret, code: codeAt(secret, now()) },
        schema: recoveryCodesResponseSchema,
      });
      return {
        secret,
        uri,
        recoveryCodes,
        /** As if some time had gone by since the last one they used. */
        async phone() {
          const where = { userId: user.id };
          await api.prisma.secondStep.update({ where, data: { usedStep: 0 } });
          return codeAt(secret, now());
        },
      };
    },
    /** A company with a program that opens sessions for it. */
    async connected(name) {
      const owner = await api.company(name);
      const { secret: key, apiKey } = await api.post('/organizations/me/api-keys', {
        token: owner.token,
        body: { name: 'ERP' },
        status: 201,
        schema: createApiKeyResponseSchema,
      });
      return { ...owner, key, keyId: apiKey.id };
    },
    /** What that program does with a ticket: a session for somebody, who gets a link. */
    openFrom: ({ key }, body = {}, options = {}) =>
      api.post('/connect/sessions', {
        token: key,
        body: { technician: technician(), ...body },
        status: 201,
        schema: connectCreateSessionResponseSchema,
        ...options,
      }),
    openSession: (host, body = {}, options = {}) =>
      api.post('/sessions', {
        token: host.token,
        body,
        status: 201,
        schema: createSessionResponseSchema,
        ...options,
      }),
    join: (code, body = {}, options = {}) =>
      api.post(`/sessions/${code}/join`, { body, schema: joinSessionResponseSchema, ...options }),

    /** Until that many requests are held by the database, behind somebody else. */
    held: (count = 1) =>
      eventually(async () => {
        const [{ waiting }] = await api.prisma.$queryRaw`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        return waiting >= count;
      }, 'they did not wait for each other'),

    async stop() {
      await app.close();
      if (!existing) {
        await database.drop();
      }
    },
  };
  return api;
}

function readAccessMail(message) {
  assert.ok(message, 'the message reached the mailbox');
  const code = message.text.match(/código de acceso es (\d{6})\b/)?.[1];
  const href = message.html.match(/href="([^"]+)"/)?.[1];
  assert.ok(
    code && href && message.html.includes(code) && message.text.includes(href),
    'both versions of the message say the same',
  );
  return { code, href, token: new URL(href).searchParams.get('token') };
}

function invitationToken(message) {
  assert.ok(message, 'the invitation reached the mailbox');
  const href = message.html.match(/href="([^"]+)"/)?.[1];
  assert.ok(message.text.includes(href), 'both versions of the message carry the link');
  const [, token] = new URL(href).pathname.match(/^\/invitacion\/([\w-]{43})$/);
  return token;
}

/** A valid session code for each number. */
const codeOf = (number) => {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  return Array.from({ length: 5 }, (_, i) => alphabet[Math.floor(number / 31 ** i) % 31]).join('');
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for something that happens in the background. */
async function eventually(check, message = 'it never happened') {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) {
      return;
    }
    await wait(30);
  }
  assert.fail(message);
}

module.exports = {
  codeOf,
  contents,
  customers,
  environment,
  eventually,
  invitationToken,
  newEmail,
  panel,
  passOf,
  readAccessMail,
  startApi,
  technician,
  wait,
};
