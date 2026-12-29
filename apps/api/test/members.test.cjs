const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  authSessionSchema,
  authenticatedUserSchema,
  memberSchema,
  membersResponseSchema,
  organizationSchema,
  sessionDetailResponseSchema,
} = require('@lume/protocol');

const { newEmail, panel, startApi } = require('./support/api.cjs');

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const me = (person) =>
  api.get('/auth/me', { token: person.token, schema: authenticatedUserSchema });
const members = async (person) =>
  (
    await api.get('/organizations/me/members', {
      token: person.token,
      schema: membersResponseSchema,
    })
  ).members;
const setRole = (actor, target, role, options = {}) =>
  api.patch(`/organizations/me/members/${target.user.id}`, {
    token: actor.token,
    body: { role },
    schema: memberSchema,
    ...options,
  });
const remove = (actor, target, status = 204) =>
  api.delete(`/organizations/me/members/${target.user.id}`, { token: actor.token, status });
const rolesOf = async (person) =>
  Object.fromEntries((await members(person)).map(({ id, role }) => [id, role]));

test('whoever opens a company owns it, and nobody opens two', async () => {
  const ana = await api.signIn();
  assert.equal(ana.user.role, null);
  const create = (options) =>
    api.post('/organizations', {
      token: ana.token,
      body: { name: 'Muñoz & Cía.', plan: 'ENTERPRISE', id: 'chosen' },
      schema: organizationSchema,
      ...options,
    });
  const results = await Promise.all([1, 2, 3].map(() => create({ status: [201, 409] })));
  const [organization] = results.filter(({ id }) => id);
  assert.equal(results.filter(({ id }) => id).length, 1, 'also when asked three times at once');
  assert.deepEqual([organization.slug, organization.plan], ['munoz-cia', 'FREE']);
  assert.equal(
    await api.prisma.organization.count({ where: { slug: { startsWith: 'munoz' } } }),
    1,
  );
  const { role, organizationId } = await me(ana);
  assert.deepEqual([role, organizationId], ['OWNER', organization.id]);
});

test('two companies may have the same name, and a chosen address is respected', async () => {
  const [first, second] = [await api.company('Gemelas'), await api.company('Gemelas')];
  assert.equal(first.organization.slug, 'gemelas');
  assert.match(second.organization.slug, /^gemelas-[a-z0-9]{6}$/);
  assert.match((await api.company('!')).organization.slug, /^[a-z0-9-]{2,40}$/);
  const luis = await api.signIn();
  const create = (slug, options) =>
    api.post('/organizations', {
      token: luis.token,
      body: { name: 'Otra', slug },
      schema: organizationSchema,
      ...options,
    });
  await create('gemelas', { status: 409 });
  assert.equal((await me(luis)).organizationId, null);
  assert.equal((await create('la-otra', { status: 201 })).slug, 'la-otra');
});

test('only owners and administrators rename the company', async () => {
  const owner = await api.company('Antes');
  const [admin, technician] = [await api.member(owner, 'ADMIN'), await api.member(owner)];
  const rename = (person, options) =>
    api.patch('/organizations/me', {
      token: person.token,
      body: { name: 'Después' },
      schema: organizationSchema,
      ...options,
    });
  await rename(technician, { status: 403 });
  await rename(await api.signIn(), { status: 403 });
  assert.equal((await rename(admin)).name, 'Después');
  const seen = await api.get('/organizations/me', {
    token: technician.token,
    schema: organizationSchema,
  });
  assert.equal(seen.name, 'Después');
});

test('owners and administrators see who is in the team and when they were last around', async () => {
  const owner = await api.company();
  const admin = await api.member(owner, 'ADMIN');
  const technician = await api.member(owner);
  await api.prisma.user.create({
    data: { email: newEmail('nueva'), organizationId: owner.organization.id, name: 'Nueva' },
  });
  const list = await members(admin);
  assert.deepEqual(
    list.map(({ email, role }) => [email.split('-')[0], role]),
    [
      ['propietaria', 'OWNER'],
      ['admin', 'ADMIN'],
      ['technician', 'TECHNICIAN'],
      ['nueva', 'TECHNICIAN'],
    ],
  );
  assert.ok(Date.now() - new Date(list[0].lastSeenAt) < 60_000);
  assert.equal(list[3].lastSeenAt, null);
  await api.get('/organizations/me/members', { token: technician.token, status: 403 });
  await api.get('/organizations/me/members', { token: (await api.signIn()).token, status: 403 });
});

test('an administrator cannot touch an owner, nor make one', async () => {
  const owner = await api.company();
  const [admin, other, technician] = [
    await api.member(owner, 'ADMIN'),
    await api.member(owner, 'ADMIN'),
    await api.member(owner),
  ];
  await setRole(admin, owner, 'TECHNICIAN', { status: 403 });
  await remove(admin, owner, 403);
  await setRole(admin, admin, 'OWNER', { status: 403 });
  await setRole(admin, technician, 'OWNER', { status: 403 });
  assert.equal((await setRole(admin, technician, 'ADMIN')).role, 'ADMIN');
  assert.equal((await setRole(admin, other, 'TECHNICIAN')).role, 'TECHNICIAN');
  await setRole(other, technician, 'TECHNICIAN', { status: 403 });
  await remove(other, technician, 403);
  await setRole(owner, technician, 'BOSS', { status: 400 });
  assert.equal((await setRole(owner, admin, 'OWNER')).role, 'OWNER');
  assert.equal((await setRole(admin, owner, 'TECHNICIAN')).role, 'TECHNICIAN');
});

test('a company never loses its last owner, not even in a race', async () => {
  const owner = await api.company();
  await api.member(owner);
  await setRole(owner, owner, 'ADMIN', { status: 409 });
  await remove(owner, owner, 409);

  for (let round = 0; round < 5; round += 1) {
    const a = await api.company();
    const second = await api.member(a, 'OWNER');
    const attempts = await Promise.all([
      api.send('PATCH', `/organizations/me/members/${a.user.id}`, {
        token: a.token,
        body: { role: 'TECHNICIAN' },
        status: [200, 409],
        schema: memberSchema,
      }),
      api.send('DELETE', `/organizations/me/members/${second.user.id}`, {
        token: second.token,
        status: [204, 409],
      }),
    ]);
    const refused = attempts.filter(({ status }) => status === 409);
    assert.equal(refused.length, 1, 'one of the two has to stay');
    const owners = await api.prisma.user.count({
      where: { organizationId: a.organization.id, role: 'OWNER' },
    });
    assert.equal(owners, 1);
  }
});

test('somebody removed is out at once, and their sessions stay with the company', async () => {
  const owner = await api.company();
  const technician = await api.member(owner);
  const { session } = await api.openSession(technician, { clientName: 'Cliente' });
  await remove(owner, technician);

  await api.get('/auth/me', { token: technician.token, status: 401 });
  await api.post('/auth/refresh', {
    cookie: technician.cookie,
    headers: { origin: panel },
    status: 401,
  });
  assert.deepEqual(Object.values(await rolesOf(owner)), ['OWNER']);

  const detail = (person, options) =>
    api.get(`/sessions/${session.id}`, {
      token: person.token,
      schema: sessionDetailResponseSchema,
      ...options,
    });
  const kept = await detail(owner);
  assert.equal(kept.session.hostUserId, technician.user.id);
  assert.equal(kept.session.status, 'CANCELLED', 'nobody works for a company they have left');
  assert.deepEqual(
    api.signaling.ends(session.id).map(({ reason }) => reason),
    ['technician'],
  );

  // They can still use Lume on their own, without what they left behind.
  const back = await api.signIn(technician.email);
  assert.deepEqual([back.user.organizationId, back.user.role], [null, null]);
  await detail(back, { status: 404 });
  await remove(owner, technician, 404);
});

test('nobody reaches into another company', async () => {
  const [mine, theirs] = [await api.company(), await api.company()];
  const worker = await api.member(theirs);
  await setRole(mine, worker, 'ADMIN', { status: 404 });
  await remove(mine, worker, 404);
  await setRole(mine, theirs, 'TECHNICIAN', { status: 404 });
  await setRole(mine, { user: { id: 'made-up' } }, 'ADMIN', { status: 404 });
  assert.equal((await members(mine)).length, 1);
  const { body } = await api.send('POST', '/auth/refresh', {
    token: worker.token,
    schema: authSessionSchema,
  });
  assert.equal(body.user.role, 'TECHNICIAN');
});
