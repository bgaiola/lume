const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  createSessionResponseSchema,
  hostTokenResponseSchema,
  joinTokenPayloadSchema,
  sessionFeedbackTokenPayloadSchema,
  sessionHostTokenPayloadSchema,
  sessionInfoResponseSchema,
} = require('@lume/protocol');

const { contents, customers, startApi } = require('./support/api.cjs');

const minute = 60_000;
const pending = 15 * minute;
const longest = 240 * minute;

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const about = (actual, expected, margin = 5_000) =>
  assert.ok(
    Math.abs(new Date(actual) - new Date(expected)) < margin,
    `${new Date(actual).toISOString()} is not about ${new Date(expected).toISOString()}`,
  );
const ends = (token) => contents(token).exp * 1000;
const hostToken = (person, key, options = {}) =>
  api.post(`/sessions/${key}/host-token`, {
    token: person.token,
    schema: hostTokenResponseSchema,
    ...options,
  });
const createdOf = async ({ session }) => new Date(session.createdAt).getTime();

test('a technician opens a session and gets everything to work in it', async () => {
  const owner = await api.company();
  const opened = await api.openSession(owner, {
    clientName: '  María  ',
    hostUserId: 'someone-else',
    organizationId: 'another',
    status: 'ACTIVE',
    externalRef: 'x',
  });
  const { session } = opened;
  assert.deepEqual(
    [session.clientName, session.hostUserId, session.organizationId, session.status],
    ['María', owner.user.id, owner.organization.id, 'PENDING'],
  );
  assert.deepEqual([session.externalRef, session.outcome, session.rating], [null, null, null]);
  assert.equal(session.hostName, owner.email.split('@')[0]);
  assert.equal(opened.joinUrl, `${customers}/${session.code}`);
  assert.equal(opened.signalingUrl, 'wss://signaling.lume.test');
  assert.equal(opened.iceServers[1].credential, 'a-relay-password-for-tests');
  about(session.expiresAt, Date.now() + pending);

  // The technician comes back with it after a cut, however long the session gets.
  const token = sessionHostTokenPayloadSchema.parse(contents(opened.hostToken));
  assert.deepEqual([token.sub, token.sessionId], [owner.user.id, session.id]);
  assert.equal(new Date(opened.hostTokenExpiresAt).getTime(), ends(opened.hostToken));
  about(opened.hostTokenExpiresAt, (await createdOf(opened)) + pending + longest);
});

test('the same Idempotency-Key opens one session, also when both requests arrive at once', async () => {
  const [ana, luis] = [await api.signIn(), await api.signIn()];
  const open = (person, key) =>
    api.openSession(person, {}, { headers: { 'idempotency-key': key } });
  const first = await open(ana, 'click-1');
  assert.equal((await open(ana, 'click-1')).session.id, first.session.id);
  assert.notEqual((await open(ana, 'click-2')).session.id, first.session.id);
  assert.notEqual((await open(luis, 'click-1')).session.id, first.session.id, 'keys are personal');
  const together = await Promise.all(Array.from({ length: 6 }, () => open(ana, 'click-3')));
  assert.equal(new Set(together.map(({ session }) => session.id)).size, 1);
  const stored = await api.prisma.session.findUnique({ where: { id: first.session.id } });
  assert.match(stored.idempotencyKey, /^[0-9a-f]{64}$/);
  for (const key of ['', ' ', 'x'.repeat(121)]) {
    await api.openSession(ana, {}, { headers: { 'idempotency-key': key }, status: 400 });
  }
});

test('the customer joins with nothing but the code', async () => {
  const opened = await api.openSession(await api.company('Reparaciones Gil'));
  const { code } = opened.session;
  const info = await api.get(`/sessions/${code.toLowerCase()}/info`, {
    schema: sessionInfoResponseSchema,
  });
  assert.equal(info.organizationName, 'Reparaciones Gil');

  const joined = await api.join(code, { clientName: 'Pilar', metadata: { os: 'Windows' } });
  assert.deepEqual([joined.session.status, joined.session.clientName], ['ACTIVE', 'Pilar']);
  about(joined.session.expiresAt, Date.now() + longest);
  const token = joinTokenPayloadSchema.parse(contents(joined.joinToken));
  assert.equal(token.sessionId, opened.session.id);
  assert.match(token.participant, /^[\w-]{22,64}$/);
  assert.equal(new Date(joined.joinTokenExpiresAt).getTime(), ends(joined.joinToken));
  about(joined.joinTokenExpiresAt, joined.session.expiresAt, 1_001);

  const feedback = sessionFeedbackTokenPayloadSchema.parse(contents(joined.feedbackToken));
  assert.equal(feedback.sessionId, opened.session.id);
  about(
    ends(joined.feedbackToken),
    new Date(joined.session.expiresAt).getTime() + 24 * 60 * minute,
  );
});

test('what the technician writes never reaches the customer', async () => {
  const opened = await api.openSession(await api.signIn());
  await api.prisma.session.update({
    where: { id: opened.session.id },
    data: {
      notes: 'PRIVATE',
      summary: 'PRIVATE',
      outcome: 'UNRESOLVED',
      rating: 1,
      ratingComment: 'PRIVATE',
      externalRef: 'PRIVATE',
    },
  });
  const joined = await api.join(opened.session.code);
  const info = await api.get(`/sessions/${opened.session.code}/info`, {
    schema: sessionInfoResponseSchema,
  });
  assert.doesNotMatch(JSON.stringify([joined, info]), /PRIVATE|UNRESOLVED/);
});

test('coming back with the previous token keeps the seat, and a bad one never gets in the way', async () => {
  const host = await api.signIn();
  const { session } = await api.openSession(host);
  const seat = (answer) => contents(answer.joinToken).participant;
  const first = await api.join(session.code);
  const back = await api.join(session.code, { previousToken: first.joinToken });
  assert.equal(seat(back), seat(first));

  const { iat: _iat, exp: _exp, iss: _iss, ...payload } = contents(first.joinToken);
  const expired = await api.sign(payload, { expiresIn: -60 });
  assert.equal(seat(await api.join(session.code, { previousToken: expired })), seat(first));

  const elsewhere = await api.join((await api.openSession(host)).session.code);
  const { sessionId, sessionCode } = payload;
  const refused = [
    'garbage',
    '',
    'x'.repeat(3_000),
    42,
    elsewhere.joinToken,
    first.feedbackToken,
    `${first.joinToken}x`,
    await api.sign({ ...payload, type: 'session-feedback' }),
    await api.sign(payload, { secret: 'a-secret-that-is-not-the-one-of-the-api' }),
    await api.sign({ sub: 'session-join:x', type: 'session-join', sessionId, sessionCode }),
  ];
  const seats = new Set([seat(first), seat(elsewhere)]);
  for (const previousToken of refused) {
    seats.add(seat(await api.join(session.code, { previousToken })));
  }
  assert.equal(seats.size, refused.length + 2, 'each of them is a new visit');
});

test('the technician comes back by code or by id', async () => {
  const owner = await api.company();
  const colleague = await api.member(owner);
  const opened = await api.openSession(owner);
  const { id, code } = opened.session;
  for (const key of [id, code, code.toLowerCase()]) {
    const again = await hostToken(owner, key);
    assert.equal(again.session.id, id);
    assert.equal(again.joinUrl, opened.joinUrl);
    assert.equal(ends(again.hostToken), ends(opened.hostToken));
  }
  await hostToken(colleague, id, { status: 403 });
  await hostToken(owner, 'ZZZZZ', { status: 404 });
  await api.post(`/sessions/${id}/end`, { token: owner.token, schema: null });
  await hostToken(owner, id, { status: 409 });
});

test('a session that is over or out of date lets nobody in', async () => {
  const host = await api.signIn();
  const ended = (await api.openSession(host)).session;
  await api.post(`/sessions/${ended.id}/end`, { token: host.token, schema: null });
  await api.join(ended.code, {}, { status: 409 });
  await api.get(`/sessions/${ended.code}/info`, { status: 409 });

  const late = (await api.openSession(host)).session;
  await api.prisma.session.update({ where: { id: late.id }, data: { expiresAt: new Date() } });
  await api.join(late.code, {}, { status: 410 });
  await hostToken(host, late.id, { status: 410 });
  await api.join('ZZZZZ', {}, { status: 404 });
  await api.join('nope', {}, { status: 400 });
});

test('joining and ending at once never brings a session back to life', async () => {
  const host = await api.signIn();
  for (let round = 0; round < 8; round += 1) {
    const { session } = await api.openSession(host);
    await Promise.all([
      api.join(session.code, {}, { status: [200, 409] }),
      api.post(`/sessions/${session.id}/end`, { token: host.token, schema: null }),
      api.join(session.code, {}, { status: [200, 409] }),
    ]);
    const { status, endedAt } = await api.prisma.session.findUnique({ where: { id: session.id } });
    assert.equal(status, 'ENDED');
    assert.ok(endedAt);
  }
});

test('coming back does not make the session longer', async () => {
  const { session } = await api.openSession(await api.signIn());
  const first = await api.join(session.code);
  const second = await api.join(session.code);
  assert.equal(second.session.expiresAt, first.session.expiresAt);
  assert.equal(second.session.startedAt, first.session.startedAt);
});

test('the relay credentials last as long as the session can', async (t) => {
  const relay = 'https://rtc.live.cloudflare.com/';
  const asked = [];
  const original = global.fetch;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (!String(url).startsWith(relay)) {
      return original(url, options);
    }
    asked.push(JSON.parse(options.body).ttl);
    return Response.json({
      iceServers: {
        urls: ['turn:cf.lume.test'],
        username: `user-${asked.length}`,
        credential: 'c',
      },
    });
  });
  const cloudflare = { CLOUDFLARE_TURN_TOKEN_ID: 'id', CLOUDFLARE_TURN_API_TOKEN: 'token' };
  const withCloudflare = await startApi({ database: api.database, env: cloudflare });
  t.after(() => withCloudflare.stop());
  const host = await withCloudflare.signIn();
  const opened = await withCloudflare.openSession(host);
  const joined = await withCloudflare.join(opened.session.code);
  assert.deepEqual(asked, [15_300, 15_300], 'pending time plus the longest session');
  assert.deepEqual(
    [opened, joined].map(({ iceServers }) => iceServers[0].username),
    ['user-1', 'user-2'],
    'each person has their own',
  );

  const longer = await startApi({
    database: api.database,
    env: { ...cloudflare, CLOUDFLARE_TURN_TTL_SECONDS: '80000' },
  });
  t.after(() => longer.stop());
  await longer.openSession(await longer.signIn());
  assert.equal(asked.at(-1), 80_000);
});

test('an account without a company works alone', async () => {
  const { session } = await api.openSession(await api.signIn());
  assert.equal(session.organizationId, null);
  await api.post('/sessions', { body: {}, status: 401 });
  await api.post('/sessions', { token: 'x', body: {}, status: 401 });
  const ana = await api.signIn();
  for (const body of [{ clientName: '' }, { clientName: 'x'.repeat(121) }, []]) {
    await api.post('/sessions', { token: ana.token, body, status: 400 });
  }
  await api.post('/sessions', {
    token: ana.token,
    body: {},
    status: 201,
    schema: createSessionResponseSchema,
  });
});
