const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { isoDateStringSchema } = require('@lume/protocol');
const { z } = require('zod');

const { createDatabase } = require('./support/database.cjs');
const { eventually, startApi } = require('./support/api.cjs');

const healthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  service: z.literal('lume-api'),
  release: z.string(),
  database: z.literal('ok'),
  signaling: z.enum(['ok', 'unreachable']),
  relay: z.enum(['cloudflare', 'static']),
  email: z.enum(['configured', 'missing']),
  timestamp: isoDateStringSchema,
});

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

test('it says that everything works, and which version is running', async () => {
  const { timestamp, ...health } = await api.get('/health', { schema: healthSchema });
  assert.ok(Date.now() - new Date(timestamp) < 5_000);
  assert.deepEqual(health, {
    status: 'ok',
    service: 'lume-api',
    release: 'test-release',
    database: 'ok',
    signaling: 'ok',
    relay: 'static',
    email: 'configured',
  });
});

test('signaling is asked now and then, not every time somebody asks', async () => {
  const asked = api.signaling.health;
  for (let i = 0; i < 10; i += 1) {
    await api.get('/health', { schema: healthSchema });
  }
  assert.equal(api.signaling.health, asked);
});

for (const mode of ['broken', 'silent']) {
  test(`with signaling ${mode} the API still serves, and says so`, async (t) => {
    const { startSignaling } = require('./support/servers.cjs');
    const signaling = await startSignaling();
    signaling.mode = mode;
    const alone = await startApi({
      database: api.database,
      env: {
        SIGNALING_INTERNAL_URL: signaling.url,
        CLOUDFLARE_TURN_TOKEN_ID: 'id',
        CLOUDFLARE_TURN_API_TOKEN: 'token',
        RESEND_API_KEY: '',
      },
    });
    t.after(() => alone.stop());
    const started = Date.now();
    const health = await alone.get('/health', { schema: healthSchema });
    assert.ok(Date.now() - started < 3_500, 'inside the time a deploy gives it');
    assert.deepEqual(
      [health.status, health.signaling, health.relay, health.email],
      ['degraded', 'unreachable', 'cloudflare', 'missing'],
    );
  });
}

test('without the database it is not healthy, and comes back when the database does', async (t) => {
  const database = await createDatabase();
  const alone = await startApi({ database });
  t.after(async () => {
    await alone.stop();
    await database.drop();
  });
  const { prisma } = alone;
  const query = prisma.$queryRaw;
  prisma.$queryRaw = () => Promise.reject(new Error('the database is down: password=SECRET'));
  const answer = await alone.get('/health', { status: 503 });
  assert.doesNotMatch(JSON.stringify(answer), /SECRET/);
  prisma.$queryRaw = () => new Promise(() => undefined);
  const started = Date.now();
  await alone.get('/health', { status: 503 });
  assert.ok(Date.now() - started < 3_500, 'a database that hangs counts as down');
  prisma.$queryRaw = query;
  await eventually(
    async () => (await alone.get('/health', { schema: healthSchema })).status === 'ok',
  );
});
