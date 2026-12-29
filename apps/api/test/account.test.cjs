const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const {
  authenticatedUserSchema,
  connectListSessionsResponseSchema,
  createApiKeyResponseSchema,
  invitationSchema,
  isoDateStringSchema,
  listSessionsResponseSchema,
  loginDeviceSchema,
  secondStepStateSchema,
  sessionDetailResponseSchema,
} = require('@lume/protocol');
const { z } = require('zod');

const { codeOf, invitationToken, startApi } = require('./support/api.cjs');

/** The API has no other reader for this file, so its shape is written down here. */
const exportSchema = z.object({
  exportedAt: isoDateStringSchema,
  user: authenticatedUserSchema,
  organization: z.object({ name: z.string() }).nullable(),
  devices: z.array(loginDeviceSchema),
  secondStep: secondStepStateSchema,
  sessions: z.array(sessionDetailResponseSchema),
});

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const me = (person, options = {}) =>
  api.get('/users/me', { token: person.token, schema: authenticatedUserSchema, ...options });
const erase = (person, status = 204) => api.delete('/users/me', { token: person.token, status });
const left = (id) => api.prisma.session.findUnique({ where: { id }, include: { hostUser: true } });
const detail = (person, id) =>
  api.get(`/sessions/${id}`, { token: person.token, schema: sessionDetailResponseSchema });

test('people change their name, and only that', async () => {
  const owner = await api.company();
  const ana = await api.member(owner);
  const rename = (body, options = {}) =>
    api.patch('/users/me', { token: ana.token, body, schema: authenticatedUserSchema, ...options });
  const changed = await rename({
    name: '  Ana  ',
    role: 'OWNER',
    organizationId: null,
    email: 'other@example.invalid',
    avatarUrl: 'https://example.invalid/x.png',
    id: 'x',
  });
  assert.deepEqual(changed, { ...ana.user, name: 'Ana' });
  assert.deepEqual(await me(ana), changed);
  for (const body of [{}, { name: '' }, { name: 'x'.repeat(121) }, { name: null }]) {
    await rename(body, { status: 400 });
  }
});

test('people take their data with them', async () => {
  const owner = await api.company('Talleres Ruiz');
  const ana = await api.member(owner);
  const { session } = await api.openSession(ana, { clientName: 'Pilar' });
  await api.join(session.code);
  await api.patch(`/sessions/${session.id}`, {
    token: ana.token,
    body: { notes: 'Notas de Ana' },
    schema: sessionDetailResponseSchema,
  });
  await api.openSession(owner, { clientName: 'Cliente de la dueña' });
  // Enough to need several pages.
  await api.prisma.session.createMany({
    data: Array.from({ length: 430 }, (_, i) => ({
      code: codeOf(i),
      hostUserId: ana.user.id,
      organizationId: owner.organization.id,
      clientName: `Cliente ${i}`,
      createdAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(),
    })),
  });
  const { body, headers } = await api.send('GET', '/users/me/export', {
    token: ana.token,
    schema: exportSchema,
  });
  assert.match(headers.get('content-type'), /^application\/json/);
  assert.match(headers.get('content-disposition'), /^attachment; filename="lume-[\w-]+\.json"$/);
  assert.deepEqual(body.user, await me(ana));
  assert.deepEqual(body.organization, { name: 'Talleres Ruiz' });
  assert.equal(body.devices.length, 1);
  assert.equal(new Set(body.sessions.map((item) => item.session.id)).size, 431);
  const exported = body.sessions.find((item) => item.session.id === session.id);
  assert.deepEqual(exported, await detail(ana, session.id));
  assert.equal(exported.notes, 'Notas de Ana');
  assert.ok(!JSON.stringify(body).includes('dueña'), 'nothing of anybody else');

  const alone = await api.signIn();
  const empty = await api.get('/users/me/export', { token: alone.token, schema: exportSchema });
  assert.deepEqual([empty.organization, empty.sessions], [null, []]);
});

test('erasing an account erases the person and what they did on their own', async () => {
  const ana = await api.signIn();
  const { session } = await api.openSession(ana);
  const { joinToken } = await api.join(session.code);
  await api.post(`/sessions/${session.id}/events`, {
    token: joinToken,
    body: { events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'SHARE_STARTED' }] },
    schema: null,
  });
  await api.askToEnter(ana.email);

  await erase(ana);
  await me(ana, { status: 401 });
  assert.equal(await left(session.id), null);
  assert.equal(await api.prisma.sessionEvent.count({ where: { sessionId: session.id } }), 0);
  assert.equal(await api.prisma.loginSession.count({ where: { userId: ana.user.id } }), 0);
  assert.equal(await api.prisma.emailLoginCode.count({ where: { email: ana.email } }), 0);
  assert.equal(await api.prisma.user.count({ where: { id: ana.user.id } }), 0);
  assert.deepEqual(
    api.signaling.ends(session.id).map(({ reason }) => reason),
    ['technician'],
    'the customer is not left sharing with nobody',
  );
  const back = await api.signIn(ana.email);
  assert.notEqual(back.user.id, ana.user.id);
  assert.deepEqual([back.user.name, back.user.organizationId], [null, null]);
});

test('what somebody did for their company stays there, by nobody', async () => {
  const owner = await api.company();
  const ana = await api.signIn();
  const own = (await api.openSession(ana, { clientName: 'De antes' })).session;
  await api.post('/organizations/me/invitations', {
    token: owner.token,
    body: { email: ana.email },
    status: 201,
    schema: invitationSchema,
  });
  await api.post(`/invitations/${invitationToken(api.mail.to(ana.email).at(-1))}/accept`, {
    token: ana.token,
    schema: authenticatedUserSchema,
  });
  await api.patch('/users/me', {
    token: ana.token,
    body: { name: 'Ana Pérez' },
    schema: authenticatedUserSchema,
  });
  const { session } = await api.openSession(ana, { clientName: 'Pilar' });
  const { joinToken } = await api.join(session.code);
  await api.post(`/sessions/${session.id}/events`, {
    token: joinToken,
    body: { events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'CONTROL_ALLOWED' }] },
    schema: null,
  });
  await erase(ana);

  assert.equal(await left(own.id), null);
  const kept = await detail(owner, session.id);
  assert.equal(kept.session.hostName, 'Cuenta eliminada');
  assert.equal(kept.session.status, 'ENDED', 'nobody gives it any more');
  assert.deepEqual(
    kept.events.map(({ kind }) => kind),
    ['SESSION_CREATED', 'CUSTOMER_JOINED', 'CONTROL_ALLOWED', 'SESSION_ENDED'],
    'the company can still show who allowed what',
  );
  for (const { id } of [own, session]) {
    assert.deepEqual(
      api.signaling.ends(id).map(({ reason }) => reason),
      ['technician'],
    );
  }
  const { hostUser } = await left(session.id);
  assert.ok(!JSON.stringify(hostUser).includes(ana.email) && !/Ana/.test(hostUser.name));
  assert.deepEqual([hostUser.organizationId, hostUser.role], [null, null]);
  assert.equal(await api.prisma.loginSession.count({ where: { userId: ana.user.id } }), 0);
  await me(ana, { status: 401 });
  assert.notEqual((await api.signIn(ana.email)).user.id, ana.user.id);
});

test('whatever somebody is doing while they erase their account is not done', async () => {
  const owner = await api.company();
  const other = await api.company();
  const attempts = {
    '/organizations': { name: 'De nadie' },
    '/sessions': {},
    '/invitations/{}/accept': undefined,
  };
  for (const [path, body] of Object.entries(attempts)) {
    // What they did for a company they were in has to stay there.
    const ana = await api.member(owner);
    const { session } = await api.openSession(ana);
    await api.delete(`/organizations/me/members/${ana.user.id}`, { token: ana.token, status: 204 });
    await api.post('/organizations/me/invitations', {
      token: other.token,
      body: { email: ana.email },
      status: 201,
      schema: invitationSchema,
    });
    const invitation = invitationToken(api.mail.to(ana.email).at(-1));
    const { token } = ana;
    const answers = await api.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${ana.user.id} FOR UPDATE`;
      const erasing = erase(ana);
      await api.held(1);
      const doing = api.post(path.replace('{}', invitation), { token, body, status: 409 });
      await api.held(2);
      return [erasing, doing];
    });
    await Promise.all(answers);
    const { hostUser } = await left(session.id);
    assert.notEqual(hostUser.id, ana.user.id);
    assert.deepEqual([hostUser.name, hostUser.organizationId], ['Cuenta eliminada', null], path);
    assert.equal(await api.prisma.session.count({ where: { hostUserId: hostUser.id } }), 1, path);
    assert.equal(await api.prisma.user.count({ where: { id: ana.user.id } }), 0, path);
  }
});

test('an owner cannot leave a team without one', async () => {
  const owner = await api.company();
  const ana = await api.member(owner);
  const { message } = await erase(owner, 409);
  assert.match(message, /haz titular a otra persona/i);
  assert.equal((await me(owner)).role, 'OWNER');
  await api.patch(`/organizations/me/members/${ana.user.id}`, {
    token: owner.token,
    body: { role: 'OWNER' },
    schema: null,
  });
  await erase(owner);
  assert.equal((await me(ana)).role, 'OWNER');
});

test('two owners who erase themselves at once do not leave the team without one', async () => {
  for (let round = 0; round < 5; round += 1) {
    const first = await api.company();
    const second = await api.member(first, 'OWNER');
    await api.member(first);
    const answers = await Promise.all(
      [first, second].map(({ token }) =>
        api.send('DELETE', '/users/me', { token, status: [204, 409] }),
      ),
    );
    assert.deepEqual(answers.map(({ status }) => status).sort(), [204, 409]);
  }
});

test('when the last person goes, so does the company', async () => {
  const owner = await api.company();
  const organizationId = owner.organization.id;
  const { secret } = await api.post('/organizations/me/api-keys', {
    token: owner.token,
    body: { name: 'ERP' },
    status: 201,
    schema: createApiKeyResponseSchema,
  });
  const former = await api.member(owner);
  const { session } = await api.openSession(former, { clientName: 'De la empresa' });
  await api.delete(`/organizations/me/members/${former.user.id}`, {
    token: owner.token,
    status: 204,
  });
  await erase(owner);
  assert.equal(await api.prisma.organization.count({ where: { id: organizationId } }), 0);
  await api.get('/connect/sessions', { token: secret, status: 401 });
  // A session of the company does not become the property of whoever gave it.
  assert.equal(await left(session.id), null);
  const back = await api.signIn(former.email);
  const list = await api.get('/sessions', {
    token: back.token,
    schema: listSessionsResponseSchema,
  });
  assert.deepEqual(list.sessions, []);
});

test('what somebody did for a company they left stays there, without their name', async () => {
  const owner = await api.company();
  const former = await api.member(owner);
  await api.patch('/users/me', {
    token: former.token,
    body: { name: 'Ana Pérez' },
    schema: authenticatedUserSchema,
  });
  const { session } = await api.openSession(former, { clientName: 'Pilar' });
  await api.delete(`/organizations/me/members/${former.user.id}`, {
    token: owner.token,
    status: 204,
  });
  const back = await api.signIn(former.email);
  const own = (await api.openSession(back)).session;
  await erase(back);

  assert.equal(await left(own.id), null);
  const kept = await detail(owner, session.id);
  assert.equal(kept.session.hostName, 'Cuenta eliminada');
  const { hostUser } = await left(session.id);
  assert.doesNotMatch(JSON.stringify(hostUser), /Ana|technician-/);
  await me(back, { status: 401 });
  const again = await api.signIn(former.email);
  assert.notEqual(again.user.id, former.user.id);
});

test('a program does not notice that the person who made its key has gone', async () => {
  const owner = await api.company();
  const admin = await api.member(owner, 'ADMIN');
  const { secret } = await api.post('/organizations/me/api-keys', {
    token: admin.token,
    body: { name: 'ERP' },
    status: 201,
    schema: createApiKeyResponseSchema,
  });
  await erase(admin);
  await api.get('/connect/sessions', { token: secret, schema: connectListSessionsResponseSchema });
});
