const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { createApiKeyResponseSchema } = require('@lume/protocol');

const { startApi, wait } = require('./support/api.cjs');

/** Prepared without limits, then asked through an API with the ordinary ones. */
let setup;
let api;
before(async () => {
  setup = await startApi();
});
after(() => setup.stop());

async function limited(t, env = {}) {
  const { JWT_SECRET, MAGIC_LINK_SECRET } = setup.settings;
  api = await startApi({
    database: setup.database,
    env: { RATE_LIMIT_FACTOR: undefined, JWT_SECRET, MAGIC_LINK_SECRET, ...env },
  });
  t.after(() => api.stop());
}
/** How many of so many requests at once get through. */
async function through(count, request) {
  const statuses = await Promise.all(
    Array.from({ length: count }, async (_, i) => (await request(i)).status),
  );
  return statuses.filter((status) => status !== 429).length;
}
const get = (path, token) =>
  fetch(`${api.origin}/v1${path}`, { headers: { authorization: `Bearer ${token}` } });

test('ordinary routes take five requests a second from one address', async (t) => {
  await limited(t);
  const ana = await setup.signIn();
  assert.equal(await through(12, () => get('/auth/devices', ana.token)), 5);
  const refused = await api.get('/auth/devices', { token: ana.token, status: 429 });
  assert.equal(refused.error, 'ThrottlerException');
});

test('a home with IPv6 counts as one, whichever of its addresses it uses', async (t) => {
  await limited(t);
  const ana = await setup.signIn();
  const from = (address) => (i) =>
    fetch(`${api.origin}/v1/auth/devices`, {
      headers: { authorization: `Bearer ${ana.token}`, 'x-forwarded-for': address(i) },
    });
  assert.equal(
    await through(
      12,
      from((i) => `2001:db8:7:1:a::${i + 1}`),
    ),
    5,
  );
  assert.equal(
    await through(
      3,
      from((i) => `2001:db8:7:1::${i + 1}`),
    ),
    0,
    'however it is written',
  );
  assert.equal(
    await through(
      12,
      from((i) => `2001:db8:7:2::${i + 1}`),
    ),
    5,
    'the neighbours apart',
  );
  assert.equal(
    await through(
      12,
      from((i) => `2001:db8::${i + 1}`),
    ),
    5,
  );
  assert.equal(
    await through(
      3,
      from((i) => `2001:db8:0:0:${i + 1}::`),
    ),
    0,
  );
  assert.equal(
    await through(
      3,
      from((i) => `198.51.100.${i + 1}`),
    ),
    3,
    'IPv4 by address',
  );
});

test('the factor multiplies every limit', async (t) => {
  await limited(t, { RATE_LIMIT_FACTOR: '3' });
  const ana = await setup.signIn();
  assert.equal(await through(20, () => get('/auth/devices', ana.token)), 15);
  const { session } = await setup.openSession(ana);
  const join = () =>
    fetch(`${api.origin}/v1/sessions/${session.code}/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
  assert.equal(await through(5, join), 3, 'also the ones a route sets for itself');
});

test('a busy session reports in bursts without being turned away', async (t) => {
  await limited(t);
  const { session } = await setup.openSession(await setup.signIn());
  const { joinToken } = await setup.join(session.code);
  const report = () =>
    fetch(`${api.origin}/v1/sessions/${session.id}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${joinToken}` },
      body: JSON.stringify({
        events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'SHARE_STARTED' }],
      }),
    });
  assert.equal(await through(30, report), 20);
});

test('a whole office can open its panels and work from one address', async (t) => {
  await limited(t);
  const ana = await setup.company();
  const { session } = await setup.openSession(ana);
  for (const [method, path] of [
    ['POST', '/auth/refresh'],
    ['GET', '/auth/me'],
    ['GET', '/users/me'],
    ['GET', '/organizations/me'],
    ['GET', '/sessions?open=true'],
    ['GET', '/sessions/stats'],
    ['GET', `/sessions/${session.id}`],
    ['PATCH', `/sessions/${session.id}`],
  ]) {
    const ask = () =>
      fetch(`${api.origin}/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${ana.token}`, 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
      });
    assert.equal(await through(25, ask), 20, path);
  }
});

test('programs are counted by key, wherever they call from', async (t) => {
  await limited(t);
  const key = async () => {
    const owner = await setup.company();
    const { secret } = await setup.post('/organizations/me/api-keys', {
      token: owner.token,
      body: { name: 'ERP' },
      status: 201,
      schema: createApiKeyResponseSchema,
    });
    return secret;
  };
  const [first, second] = [await key(), await key()];
  assert.equal(await through(15, () => get('/connect/sessions', first)), 10);
  assert.equal(await through(5, () => get('/connect/sessions', second)), 5, 'each has its own');
  // Whatever address it says it comes from, a key keeps its count.
  const elsewhere = (i) =>
    fetch(`${api.origin}/v1/connect/sessions`, {
      headers: { authorization: `Bearer ${first}`, 'x-forwarded-for': `10.0.0.${i}` },
    });
  assert.equal(await through(5, elsewhere), 0);
  assert.equal(
    await through(15, () => get('/connect/sessions', 'lume_wrong')),
    10,
    'so do guesses',
  );
  await wait(1_100);
  assert.equal(await through(1, () => get('/connect/sessions', first)), 1);
});
