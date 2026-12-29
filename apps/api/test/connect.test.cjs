const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  connectCreateSessionResponseSchema,
  connectListSessionsResponseSchema,
  connectSessionResponseSchema,
  hostTokenResponseSchema,
  sessionDetailResponseSchema,
  sessionTechnicianTokenPayloadSchema,
} = require('@lume/protocol');

const {
  contents,
  customers,
  newEmail,
  panel,
  passOf,
  startApi,
  technician,
} = require('./support/api.cjs');

const minute = 60_000;

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const open = (...ask) => api.openFrom(...ask);
const get = (company, id, options = {}) =>
  api.get(`/connect/sessions/${id}`, {
    token: company.key,
    schema: connectSessionResponseSchema,
    ...options,
  });
const list = (company, query = {}) =>
  api.get(`/connect/sessions?${new URLSearchParams(query)}`, {
    token: company.key,
    schema: connectListSessionsResponseSchema,
  });

test('a ticket opens a session, with a link for each person', async () => {
  const company = await api.connected();
  const email = newEmail('erp');
  const opened = await open(company, {
    technician: { email: email.toUpperCase(), name: ' Rosa Díaz ' },
    clientName: 'Pilar',
    externalRef: 'TCK-1',
    organizationId: 'another',
  });
  const { session } = opened;
  assert.deepEqual(
    [session.status, session.clientName, session.externalRef, session.technicianName],
    ['PENDING', 'Pilar', 'TCK-1', 'Rosa Díaz'],
  );
  assert.equal(session.customerUrl, `${customers}/${session.code}`);
  assert.equal(opened.technicianUrl.split('#')[0], `${panel}/session/${session.code}`);

  const created = await api.prisma.user.findUnique({ where: { email } });
  const stored = await api.prisma.session.findUnique({
    where: { id: session.id },
    include: { events: true },
  });
  assert.deepEqual([stored.source, stored.hostUserId], ['CONNECT', created.id]);
  assert.deepEqual(
    stored.events.map(({ kind, actor }) => [kind, actor]),
    [['SESSION_CREATED', 'SYSTEM']],
  );
  const token = sessionTechnicianTokenPayloadSchema.parse(contents(passOf(opened)));
  assert.equal(token.sub, created.id);
  const lasts = contents(passOf(opened)).exp * 1000 - new Date(session.createdAt);
  assert.ok(Math.abs(lasts - (15 + 240) * minute) < 5_000);
});

test('the technician works in it without signing in, and only in it', async () => {
  const company = await api.connected();
  const opened = await open(company);
  const token = passOf(opened);
  const { id, code } = opened.session;
  const host = await api.post(`/sessions/${code}/host-token`, {
    token,
    schema: hostTokenResponseSchema,
  });
  assert.equal(host.session.id, id);
  await api.join(code);
  await api.get(`/sessions/${id}`, { token, schema: sessionDetailResponseSchema });
  await api.post(`/sessions/${id}/events`, {
    token,
    body: {
      events: [
        {
          id: '0b7c1c5e-6f0c-4c39-9a51-0d5b9a2d9f10',
          at: new Date().toISOString(),
          kind: 'VOICE_STARTED',
        },
      ],
    },
    schema: null,
  });
  await api.patch(`/sessions/${code}`, {
    token,
    body: { outcome: 'RESOLVED', summary: 'Hecho' },
    schema: sessionDetailResponseSchema,
  });
  await api.post(`/sessions/${id}/end`, { token, schema: null });

  const { session } = await get(company, id);
  assert.deepEqual(
    [session.status, session.outcome, session.summary],
    ['ENDED', 'RESOLVED', 'Hecho'],
  );
  assert.ok(session.durationSeconds >= 0 && session.durationSeconds < 60);

  const other = await open(company, { technician: { email: newEmail(), name: 'Otra' } });
  for (const [method, path] of [
    ['get', `/sessions/${other.session.id}`],
    ['patch', `/sessions/${other.session.code}`],
    ['post', `/sessions/${other.session.id}/host-token`],
    ['post', `/sessions/${other.session.id}/end`],
  ]) {
    await api[method](path, { token, body: method === 'get' ? undefined : {}, status: 404 });
  }
});

test('the same Idempotency-Key never opens a second session', async () => {
  const [company, other] = [await api.connected(), await api.connected()];
  const body = { technician: technician(), externalRef: 'TCK-2' };
  const headers = { 'idempotency-key': 'TCK-2/primera' };
  const first = await open(company, body, { headers });
  // The repeated request may even come with other data: it is the same session.
  const again = await open(company, { externalRef: 'other' }, { headers });
  assert.deepEqual(again.session, first.session);
  assert.equal(contents(passOf(again)).sub, contents(passOf(first)).sub);

  const together = await Promise.all(
    Array.from({ length: 6 }, () =>
      open(
        company,
        { technician: technician('erp-carrera@example.invalid') },
        {
          headers: { 'idempotency-key': 'at once' },
        },
      ),
    ),
  );
  assert.equal(new Set(together.map(({ session }) => session.id)).size, 1);
  assert.equal((await list(company)).sessions.length, 2);
  const elsewhere = await open(other, {}, { headers });
  assert.notEqual(elsewhere.session.id, first.session.id, 'a key only counts in its company');
  for (const key of ['', 'x'.repeat(121)]) {
    await open(company, body, { headers: { 'idempotency-key': key }, status: 400 });
  }
  await open(company, body, { headers: { 'idempotency-key': 'x'.repeat(120) } });
});

test('a program finds the sessions of its ticket, and only those of its company', async () => {
  const [company, other] = [await api.connected(), await api.connected()];
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    ids.unshift((await open(company, { externalRef: 'TCK-3' })).session.id);
  }
  await open(company, { externalRef: 'TCK-30' });
  const foreign = (await open(other, { externalRef: 'TCK-3' })).session;
  const found = await list(company, { externalRef: 'TCK-3' });
  assert.deepEqual(
    found.sessions.map(({ id }) => id),
    ids,
  );
  const first = await list(company, { externalRef: 'TCK-3', limit: '2' });
  assert.equal(first.nextCursor, ids[1]);
  const second = await list(company, { externalRef: 'TCK-3', limit: '2', cursor: ids[1] });
  assert.deepEqual([second.sessions.map(({ id }) => id), second.nextCursor], [[ids[2]], null]);
  assert.deepEqual((await list(company, { cursor: foreign.id })).sessions, []);

  await get(company, foreign.id, { status: 404 });
  await get(company, foreign.code, { status: 404 });
  for (const action of ['end', 'technician-link']) {
    await api.post(`/connect/sessions/${foreign.id}/${action}`, {
      token: company.key,
      status: 404,
    });
  }
  // What the team opened from the panel belongs to the same company.
  const { session } = await api.openSession(company);
  assert.equal((await get(company, session.id)).session.externalRef, null);
});

test('a program ends a session and signaling is told', async () => {
  const company = await api.connected();
  const { session } = await open(company);
  const end = () =>
    api.post(`/connect/sessions/${session.id}/end`, {
      token: company.key,
      schema: connectSessionResponseSchema,
    });
  const ended = await end();
  assert.equal(ended.session.status, 'CANCELLED', 'nobody ever joined');
  assert.equal(ended.session.durationSeconds, null);
  assert.deepEqual(
    api.signaling.ends(session.id).map(({ reason }) => reason),
    ['technician'],
  );
  assert.deepEqual(await end(), ended);
  const [event] = await api.prisma.sessionEvent.findMany({
    where: { sessionId: session.id, kind: 'SESSION_ENDED' },
  });
  assert.deepEqual([event.actor, event.detail], ['SYSTEM', { reason: 'integration' }]);
});

test('a new link for the technician, while there is something to enter', async () => {
  const company = await api.connected();
  const opened = await open(company);
  const link = (options = {}) =>
    api.post(`/connect/sessions/${opened.session.id}/technician-link`, {
      token: company.key,
      schema: connectCreateSessionResponseSchema,
      ...options,
    });
  const fresh = await link();
  await api.post(`/sessions/${opened.session.code}/host-token`, {
    token: passOf(fresh),
    schema: hostTokenResponseSchema,
  });
  await api.post(`/connect/sessions/${opened.session.id}/end`, {
    token: company.key,
    schema: null,
  });
  await link({ status: 409 });
});

test('a link stops working when its technician leaves the company', async () => {
  const company = await api.connected();
  const person = await api.member(company);
  const opened = await open(company, { technician: technician(person.email) });
  const read = (status) =>
    api.get(`/sessions/${opened.session.id}`, {
      token: passOf(opened),
      status,
      schema: sessionDetailResponseSchema,
    });
  await read(200);
  await api.delete(`/organizations/me/members/${person.user.id}`, {
    token: company.token,
    status: 204,
  });
  await read(401);
});

test('only with a key, and with a request that makes sense', async () => {
  const company = await api.connected();
  for (const token of [undefined, company.token, passOf(await open(company)), 'lume_x']) {
    await api.get('/connect/sessions', { token, status: 401 });
  }
  for (const body of [
    { technician: undefined },
    { technician: { email: 'x', name: 'x' } },
    { technician: { email: newEmail(), name: '' } },
    { externalRef: 'x'.repeat(121) },
  ]) {
    await open(company, body, { status: 400 });
  }
  await api.get('/connect/sessions?externalRef=', { token: company.key, status: 400 });
});
