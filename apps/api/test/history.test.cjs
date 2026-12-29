const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  listSessionsResponseSchema,
  sessionDetailResponseSchema,
  sessionStatsResponseSchema,
} = require('@lume/protocol');

const { codeOf, contents, startApi } = require('./support/api.cjs');

const minute = 60_000;
const day = 24 * 60 * minute;

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const list = (person, query = {}, options = {}) =>
  api.get(`/sessions?${new URLSearchParams(query)}`, {
    token: person.token,
    schema: listSessionsResponseSchema,
    ...options,
  });
const names = async (person, query) =>
  (await list(person, query)).sessions.map(({ clientName }) => clientName);
const detail = (person, key, options = {}) =>
  api.get(`/sessions/${key}`, {
    token: person.token,
    schema: sessionDetailResponseSchema,
    ...options,
  });
const patch = (person, key, body, options = {}) =>
  api.patch(`/sessions/${key}`, {
    token: person.token,
    body,
    schema: sessionDetailResponseSchema,
    ...options,
  });
const stats = (person) =>
  api.get('/sessions/stats', { token: person.token, schema: sessionStatsResponseSchema });

let made = 0;
/** A session as it stays in the history. */
function past(host, data = {}) {
  made += 1;
  const start = data.createdAt ?? new Date(Date.now() - 10 * minute);
  return api.prisma.session.create({
    data: {
      code: codeOf(made),
      hostUserId: host.user.id,
      organizationId: host.organization?.id ?? host.user.organizationId,
      status: 'ENDED',
      createdAt: start,
      startedAt: start,
      endedAt: new Date(start.getTime() + 5 * minute),
      expiresAt: start,
      ...data,
    },
  });
}

test('the team shares one history, and nobody else sees it', async () => {
  const owner = await api.company();
  const technician = await api.member(owner);
  const alone = await api.signIn();
  await past(owner, { clientName: 'De la dueña', createdAt: new Date(Date.now() - 2 * day) });
  await past(technician, { clientName: 'Del técnico' });
  await past(alone, { clientName: 'De otra persona' });
  await past(await api.company(), { clientName: 'De otra empresa' });

  assert.deepEqual(await names(technician), ['Del técnico', 'De la dueña']);
  assert.deepEqual(await names(owner), ['Del técnico', 'De la dueña']);
  assert.deepEqual(await names(owner, { mine: 'true' }), ['De la dueña']);
  assert.deepEqual(await names(alone), ['De otra persona']);
  const { sessions } = await list(owner);
  assert.equal(sessions[0].hostName, technician.email.split('@')[0]);
});

test('sessions from before having a company stay with whoever had them', async () => {
  const ana = await api.signIn();
  await past(ana, { clientName: 'De antes' });
  const owner = await api.company();
  await api.prisma.user.update({
    where: { id: ana.user.id },
    data: { organizationId: owner.organization.id },
  });
  await past(owner, { clientName: 'De la empresa' });
  assert.deepEqual(await names(ana), ['De la empresa', 'De antes']);
  assert.deepEqual(await names(ana, { mine: 'true' }), ['De antes']);
  assert.deepEqual(await names(owner), ['De la empresa']);
});

test('the list narrows by state, result and date', async () => {
  const ana = await api.signIn();
  const at = (days) => new Date(Date.now() - days * day);
  await past(ana, { clientName: 'esperando', status: 'PENDING', createdAt: at(1), endedAt: null });
  await past(ana, { clientName: 'en curso', status: 'ACTIVE', createdAt: at(2), endedAt: null });
  await past(ana, { clientName: 'resuelta', outcome: 'RESOLVED', createdAt: at(3) });
  await past(ana, { clientName: 'a medias', outcome: 'PENDING', createdAt: at(4) });
  await past(ana, { clientName: 'cancelada', status: 'CANCELLED', createdAt: at(5) });

  assert.deepEqual(await names(ana, { status: 'ACTIVE' }), ['en curso']);
  assert.deepEqual(await names(ana, { open: 'true' }), ['esperando', 'en curso']);
  assert.deepEqual(await names(ana, { open: 'false' }), ['resuelta', 'a medias', 'cancelada']);
  assert.deepEqual(await names(ana, { outcome: 'PENDING' }), ['a medias']);
  assert.deepEqual(await names(ana, { open: 'false', outcome: 'RESOLVED' }), ['resuelta']);
  assert.deepEqual(await names(ana, { from: at(4.5).toISOString(), to: at(2.5).toISOString() }), [
    'resuelta',
    'a medias',
  ]);
  const exact = (await list(ana, { status: 'ACTIVE' })).sessions[0].createdAt;
  assert.deepEqual(await names(ana, { from: exact, to: exact }), ['en curso'], 'both ends count');
  const offset = new Date(new Date(exact).getTime() + 2 * 60 * minute).toISOString();
  assert.deepEqual(
    await names(ana, { from: exact, to: offset.replace('Z', '+02:00') }),
    ['en curso'],
    'a date with an offset is the same instant',
  );
  for (const from of [
    '0000-01-01T00:00:00Z',
    '2020-02-29T00:00:00-23:59',
    '2020-01-01T00:00:00+23:59',
  ]) {
    assert.equal((await names(ana, { from })).length, 5, from);
  }
  for (const wrong of [
    { open: 'yes' },
    { status: 'OPEN' },
    { from: 'yesterday' },
    { limit: '0' },
    { limit: '101' },
    { cursor: "' OR 1=1" },
    { q: 'x'.repeat(121) },
  ]) {
    await list(ana, wrong, { status: 400 });
  }
});

test('the search forgives accents and capitals, and takes symbols as they are', async () => {
  const ana = await api.signIn();
  const oldest = new Date(Date.now() - 5 * day);
  const cocina = await past(ana, { clientName: 'José Muñoz', createdAt: oldest });
  await past(ana, { clientName: '100% Mueble', summary: 'Actualizado el CONTROLADOR gráfico' });
  await past(ana, { clientName: 'a_b\\c', externalRef: 'TCK-2027/01' });
  await past(ana, { clientName: 'Łukasz Çelik', summary: 'Straße' });
  await past(ana, { clientName: null });

  for (const [q, expected] of [
    ['jose munoz', ['José Muñoz']],
    ['MUÑOZ', ['José Muñoz']],
    ['muñoz'.normalize('NFD'), ['José Muñoz']],
    [cocina.code.toLowerCase(), ['José Muñoz']],
    ['grafico', ['100% Mueble']],
    ['tck-2027/01', ['a_b\\c']],
    ['lukasz celik', ['Łukasz Çelik']],
    ['STRASSE', ['Łukasz Çelik']],
    ['%', ['100% Mueble']],
    ['0%', ['100% Mueble']],
    ['_', ['a_b\\c']],
    ['a_b\\', ['a_b\\c']],
    ['\'; DROP TABLE "Session"; --', []],
    ['jose\nCCCCC', []],
    ['   ', ['José Muñoz', '100% Mueble', 'a_b\\c', 'Łukasz Çelik', null]],
  ]) {
    const found = await names(ana, { q });
    assert.deepEqual(new Set(found), new Set(expected), `searching for ${JSON.stringify(q)}`);
  }
  assert.deepEqual(await names(await api.signIn(), { q: 'jose' }), []);
  // What only the team should read is not found by its contents either.
  await patch(ana, cocina.id, { notes: 'palabrasecreta' });
  assert.deepEqual(await names(ana, { q: 'palabrasecreta' }), []);
});

test('pages neither repeat nor skip, also when many sessions share an instant', async () => {
  const owner = await api.company();
  const technician = await api.member(owner);
  const instant = new Date(Date.now() - day);
  for (let i = 0; i < 23; i += 1) {
    await past(i % 2 ? owner : technician, {
      clientName: `Cliente ${i}`,
      createdAt: i < 17 ? instant : new Date(instant.getTime() + i),
    });
  }
  const walk = async (query) => {
    const seen = [];
    let cursor;
    do {
      const page = await list(owner, { limit: '4', ...query, ...(cursor ? { cursor } : {}) });
      assert.ok(page.sessions.length <= 4);
      seen.push(...page.sessions.map(({ clientName }) => clientName));
      cursor = page.nextCursor;
      if (seen.length === 8) {
        // Somebody opens a session in the middle of it.
        await past(owner, { clientName: 'Nueva', createdAt: new Date() });
      }
    } while (cursor);
    return seen;
  };
  const all = await walk({});
  assert.equal(all.length, 23);
  assert.equal(new Set(all).size, 23);
  const searched = await walk({ q: 'cliente' });
  assert.equal(new Set(searched).size, 23);
  assert.equal((await list(owner, { q: 'cliente', limit: '23' })).nextCursor, null);
});

test('a place in the list is not a way to ask about the sessions of others', async () => {
  const [mine, theirs] = [await api.company(), await api.company()];
  await past(mine, { createdAt: new Date(Date.now() - day) });
  const other = await past(theirs);
  const [foreign, unknown] = [
    await list(mine, { cursor: other.id }),
    await list(mine, { cursor: 'clh1234567890abcdefghijkl' }),
  ];
  assert.deepEqual(foreign, unknown);
  assert.deepEqual(foreign, { sessions: [], nextCursor: null });
});

test('the front page counts the last thirty days', async () => {
  const owner = await api.company();
  const technician = await api.member(owner);
  assert.deepEqual(await stats(owner), {
    sessions: 0,
    minutes: 0,
    resolved: 0,
    withOutcome: 0,
    ratings: 0,
    averageRating: null,
  });
  await past(owner, { outcome: 'RESOLVED', rating: 5 });
  await past(technician, { outcome: 'UNRESOLVED', rating: 4 });
  await past(technician, { rating: 4 });
  await past(owner, { status: 'ACTIVE', endedAt: null });
  await past(owner, { startedAt: null, status: 'CANCELLED' });
  await past(owner, { startedAt: null, status: 'PENDING', endedAt: null });
  await past(owner, { outcome: 'RESOLVED', createdAt: new Date(Date.now() - 31 * day) });
  await past(await api.company(), { outcome: 'RESOLVED', rating: 1 });
  assert.deepEqual(await stats(technician), {
    sessions: 4,
    minutes: 15,
    resolved: 1,
    withOutcome: 2,
    ratings: 3,
    averageRating: 4.3,
  });
  await api.get('/sessions/STATS', { token: owner.token, schema: sessionStatsResponseSchema });
});

test('the technician writes down how it went, and can correct it', async () => {
  const owner = await api.company();
  const [host, colleague] = [await api.member(owner), await api.member(owner)];
  const { session } = await api.openSession(host, { clientName: 'Pilar' });
  const written = await patch(host, session.code, {
    clientName: '  Pilar Gómez ',
    outcome: 'RESOLVED',
    summary: ' Impresora reinstalada ',
    notes: 'Llamar en marzo',
    status: 'ENDED',
    hostUserId: colleague.user.id,
    organizationId: null,
    rating: 5,
    externalRef: 'x',
  });
  assert.deepEqual(
    [written.session.clientName, written.session.outcome, written.session.summary, written.notes],
    ['Pilar Gómez', 'RESOLVED', 'Impresora reinstalada', 'Llamar en marzo'],
  );
  assert.deepEqual(
    [written.session.status, written.session.hostUserId, written.session.rating],
    ['PENDING', host.user.id, null],
    'and nothing else can be changed this way',
  );
  assert.equal(written.session.organizationId, owner.organization.id);
  assert.deepEqual(await detail(colleague, session.id), written, 'the whole team can read it');

  assert.equal((await patch(owner, session.id, { outcome: 'PENDING' })).notes, 'Llamar en marzo');
  const emptied = await patch(host, session.id, {
    clientName: null,
    outcome: null,
    summary: '',
    notes: null,
  });
  assert.deepEqual(
    [emptied.session.clientName, emptied.session.outcome, emptied.session.summary, emptied.notes],
    [null, null, null, null],
  );
  assert.deepEqual(await patch(host, session.id, {}), emptied);

  await patch(colleague, session.id, { outcome: 'RESOLVED' }, { status: 403 });
  await patch(await api.company(), session.id, { outcome: 'RESOLVED' }, { status: 404 });
  await patch(host, 'ZZZZZ', { outcome: 'RESOLVED' }, { status: 404 });
  for (const wrong of [{ outcome: 'DONE' }, { summary: 'x'.repeat(4_001) }, { notes: 7 }]) {
    await patch(host, session.id, wrong, { status: 400 });
  }
});

test('the customer rates once', async () => {
  const host = await api.signIn();
  const { session } = await api.openSession(host);
  const { feedbackToken, joinToken } = await api.join(session.code);
  const rate = (token, body, status = 204, code = session.code) =>
    api.post(`/sessions/${code}/rating`, { token, body, status });
  await rate(undefined, { rating: 5 }, 401);
  await rate(joinToken, { rating: 5 }, 401);
  await rate(host.token, { rating: 5 }, 401);
  for (const body of [
    {},
    { rating: 0 },
    { rating: 6 },
    { rating: 4.5 },
    { rating: 4, comment: 'x'.repeat(1_001) },
  ]) {
    await rate(feedbackToken, body, 400);
  }
  const elsewhere = (await api.openSession(host)).session;
  await rate(feedbackToken, { rating: 5 }, 404, elsewhere.code);

  await api.post(`/sessions/${session.id}/end`, { token: host.token, schema: null });
  const answers = await Promise.all(
    [5, 4, 3].map((rating) =>
      api.send('POST', `/sessions/${session.code.toLowerCase()}/rating`, {
        token: feedbackToken,
        body: { rating, comment: ' Muy amable ' },
        status: [204, 409],
      }),
    ),
  );
  assert.equal(answers.filter(({ status }) => status === 204).length, 1);
  await rate(feedbackToken, { rating: 1 }, 409);
  const kept = await detail(host, session.id);
  assert.equal(kept.session.rating, [5, 4, 3][answers.findIndex(({ status }) => status === 204)]);
  assert.equal(kept.ratingComment, 'Muy amable');
  const rated = kept.events.filter(({ kind }) => kind === 'RATED');
  assert.deepEqual(
    rated.map(({ actor }) => actor),
    ['CUSTOMER'],
  );

  const { iat: _iat, exp: _exp, iss: _iss, ...payload } = contents(feedbackToken);
  await rate(await api.sign(payload, { expiresIn: -1 }), { rating: 5 }, 401);
});
