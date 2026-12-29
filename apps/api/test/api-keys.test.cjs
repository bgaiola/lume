const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  apiKeysResponseSchema,
  connectListSessionsResponseSchema,
  createApiKeyResponseSchema,
} = require('@lume/protocol');

const { eventually, startApi } = require('./support/api.cjs');

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const create = (person, name = 'ERP', options = {}) =>
  api.post('/organizations/me/api-keys', {
    token: person.token,
    body: { name },
    status: 201,
    schema: createApiKeyResponseSchema,
    ...options,
  });
const list = async (person) =>
  (
    await api.get('/organizations/me/api-keys', {
      token: person.token,
      schema: apiKeysResponseSchema,
    })
  ).apiKeys;
const use = (secret, options = {}) =>
  api.get('/connect/sessions', {
    token: secret,
    schema: connectListSessionsResponseSchema,
    ...options,
  });

test('a key is shown once, stored as a digest, and stops working when it is deleted', async () => {
  const owner = await api.company();
  const { apiKey, secret } = await create(owner, '  Tickets  ');
  assert.match(secret, /^lume_[\w-]{43}$/);
  assert.equal(apiKey.name, 'Tickets');
  assert.ok(secret.startsWith(apiKey.prefix) && apiKey.prefix.length < 13);
  assert.equal(apiKey.createdBy, owner.email.split('@')[0]);
  assert.equal(apiKey.lastUsedAt, null);
  const stored = await api.prisma.apiKey.findUnique({ where: { id: apiKey.id } });
  assert.ok(!JSON.stringify(stored).includes(secret.slice(13)));

  await use(secret);
  await eventually(async () => (await list(owner))[0].lastUsedAt !== null);
  const stranger = await api.company();
  await api.delete(`/organizations/me/api-keys/${apiKey.id}`, {
    token: stranger.token,
    status: 404,
  });
  await use(secret);
  await api.delete(`/organizations/me/api-keys/${apiKey.id}`, { token: owner.token, status: 204 });
  await use(secret, { status: 401 });
  await api.delete(`/organizations/me/api-keys/${apiKey.id}`, { token: owner.token, status: 404 });
  assert.deepEqual(await list(owner), []);
});

test('a key says who made it, and goes on when they do not run the company any more', async () => {
  const owner = await api.company();
  const made = {};
  for (const what of ['stays', 'demoted', 'removed', 'erased', 'erased, with sessions']) {
    const author = await api.member(owner, 'ADMIN');
    const { apiKey, secret } = await create(author, what);
    assert.equal(apiKey.createdById, author.user.id);
    made[what] = { author, secret };
  }
  const { author: worked } = made['erased, with sessions'];
  await api.openSession(worked);
  const member = ({ author }) => `/organizations/me/members/${author.user.id}`;
  const { token } = owner;
  await api.patch(member(made.demoted), { token, body: { role: 'TECHNICIAN' }, schema: null });
  await api.delete(member(made.removed), { token, status: 204 });
  for (const { author } of [made.erased, { author: worked }]) {
    await api.delete('/users/me', { token: author.token, status: 204 });
  }

  const keys = await list(owner);
  assert.equal(keys.length, 5);
  for (const { name, createdBy, createdById } of keys) {
    const { author, secret } = made[name];
    // Whoever is still in Lume can be found among the members, or missed there.
    const expected = name.startsWith('erased')
      ? ['Cuenta eliminada', null]
      : [author.email.split('@')[0], author.user.id];
    assert.deepEqual([createdBy, createdById], expected, name);
    await use(secret);
  }
});

test('its last use is written down at most once a minute', async () => {
  const owner = await api.company();
  const { apiKey, secret } = await create(owner);
  const lastUse = async () =>
    (await api.prisma.apiKey.findUnique({ where: { id: apiKey.id } })).lastUsedAt;
  const set = (ago) =>
    api.prisma.apiKey.update({
      where: { id: apiKey.id },
      data: { lastUsedAt: new Date(Date.now() - ago) },
    });
  const { lastUsedAt: recent } = await set(40_000);
  await use(secret);
  await use(secret);
  assert.deepEqual(await lastUse(), recent);
  await set(70_000);
  await use(secret);
  await eventually(async () => Date.now() - (await lastUse()) < 10_000);
});

test('only owners and administrators manage keys', async () => {
  const owner = await api.company();
  const [admin, technician] = [await api.member(owner, 'ADMIN'), await api.member(owner)];
  const { apiKey } = await create(admin);
  assert.deepEqual(
    (await list(owner)).map(({ id }) => id),
    [apiKey.id],
  );
  for (const person of [technician, await api.signIn()]) {
    await create(person, 'x', { status: 403 });
    await api.get('/organizations/me/api-keys', { token: person.token, status: 403 });
    await api.delete(`/organizations/me/api-keys/${apiKey.id}`, {
      token: person.token,
      status: 403,
    });
  }
  await create(owner, '', { status: 400 });
  await create(owner, 'x'.repeat(61), { status: 400 });
});

test('a company has at most twenty keys, also when asked all at once', async () => {
  const owner = await api.company();
  const digest = (i) => String(i).padStart(64, 'f');
  await api.prisma.apiKey.createMany({
    data: Array.from({ length: 18 }, (_, i) => ({
      organizationId: owner.organization.id,
      name: `Clave ${i}`,
      prefix: 'lume_x',
      digest: digest(i),
    })),
  });
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      api.send('POST', '/organizations/me/api-keys', {
        token: owner.token,
        body: { name: 'Otra' },
        status: [201, 409],
        schema: createApiKeyResponseSchema,
      }),
    ),
  );
  assert.equal(results.filter(({ status }) => status === 201).length, 2);
});

test('what is not a key opens nothing', async () => {
  const owner = await api.company();
  const { secret } = await create(owner);
  for (const wrong of [
    undefined,
    owner.token,
    'lume_',
    `${secret}x`,
    secret.slice(0, -1),
    secret.replace('lume_', 'LUME_'),
    `lume_${'a'.repeat(43)}`,
  ]) {
    await use(wrong, { status: 401 });
  }
  await api.get('/sessions', { token: secret, status: 401 });
});
