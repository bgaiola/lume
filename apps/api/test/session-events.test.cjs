const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { sessionDetailResponseSchema } = require('@lume/protocol');
const { z } = require('zod');

const { contents, startApi } = require('./support/api.cjs');

const acceptedSchema = z.object({ accepted: z.number().int() });
const minute = 60_000;

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const event = (kind = 'SHARE_STARTED', more = {}) => ({
  id: randomUUID(),
  at: new Date().toISOString(),
  kind,
  ...more,
});
const report = (token, key, events, options = {}) =>
  api.post(`/sessions/${key}/events`, {
    token,
    body: { events },
    schema: acceptedSchema,
    ...options,
  });
const timeline = async (person, key) =>
  (await api.get(`/sessions/${key}`, { token: person.token, schema: sessionDetailResponseSchema }))
    .events;
/** A session with its customer inside. */
async function live(host) {
  const { session } = await api.openSession(host ?? (await api.signIn()));
  return { ...session, customer: (await api.join(session.code)).joinToken };
}

test('both sides report, and each is recorded as who they are', async () => {
  const host = await api.signIn();
  const session = await live(host);
  const allowed = event('CONTROL_ALLOWED');
  const file = event('FILE_TO_CUSTOMER', {
    detail: { fileName: 'driver.zip', fileSize: 10, contents: 'SECRET' },
  });
  assert.deepEqual(await report(session.customer, session.id, [allowed]), { accepted: 1 });
  assert.deepEqual(await report(host.token, session.code, [{ ...file, actor: 'CUSTOMER' }]), {
    accepted: 1,
  });
  const events = await timeline(host, session.id);
  assert.deepEqual(
    events.map(({ kind, actor, detail }) => [kind, actor, detail]),
    [
      ['SESSION_CREATED', 'TECHNICIAN', null],
      ['CUSTOMER_JOINED', 'CUSTOMER', null],
      ['CONTROL_ALLOWED', 'CUSTOMER', null],
      ['FILE_TO_CUSTOMER', 'TECHNICIAN', { fileName: 'driver.zip', fileSize: 10 }],
    ],
  );
  assert.deepEqual(events[2], { ...allowed, actor: 'CUSTOMER', detail: null });
});

test('the technician cannot claim a permission', async () => {
  const host = await api.signIn();
  const session = await live(host);
  const permissions = ['CONTROL', 'CAPTURE', 'RECORD', 'DISPLAY', 'CLIPBOARD'].flatMap((what) => [
    `${what}_ALLOWED`,
    `${what}_DENIED`,
  ]);
  for (const kind of permissions) {
    await report(host.token, session.id, [event('SHARE_STARTED'), event(kind)], { status: 403 });
  }
  assert.equal((await timeline(host, session.id)).length, 2, 'nor slip one in among others');
  assert.deepEqual(
    await report(
      session.customer,
      session.id,
      permissions.map((k) => event(k)),
    ),
    {
      accepted: 10,
    },
  );
});

test('nobody reports what only the API knows', async () => {
  const host = await api.signIn();
  const session = await live(host);
  for (const kind of ['SESSION_CREATED', 'CUSTOMER_JOINED', 'SESSION_ENDED', 'RATED', 'OTHER']) {
    await report(session.customer, session.id, [event(kind)], { status: 400 });
    await report(host.token, session.id, [event(kind)], { status: 400 });
  }
  for (const events of [[], [{ ...event(), id: 'x' }], Array.from({ length: 51 }, () => event())]) {
    await report(session.customer, session.id, events, { status: 400 });
  }
});

test('a batch sent twice is recorded once, also when both arrive together', async () => {
  const host = await api.signIn();
  const session = await live(host);
  const batch = Array.from({ length: 20 }, () => event());
  const results = await Promise.all(
    Array.from({ length: 4 }, () => report(session.customer, session.id, batch)),
  );
  assert.equal(
    results.reduce((sum, { accepted }) => sum + accepted, 0),
    20,
  );
  const [first] = batch;
  // Neither a second version of an event nor another spelling of its id changes it.
  const changed = { ...first, id: first.id.toUpperCase(), kind: 'SHARE_STOPPED' };
  assert.deepEqual(await report(session.customer, session.id, [changed]), { accepted: 0 });
  const events = await timeline(host, session.id);
  assert.equal(events.length, 22);
  assert.equal(events.find(({ id }) => id === first.id).kind, 'SHARE_STARTED');
});

test('an id used in another session is neither revealed nor overwritten', async () => {
  const [mine, theirs] = [await live(), await live()];
  const original = event('SHARE_STARTED');
  await report(theirs.customer, theirs.id, [original]);
  assert.deepEqual(await report(mine.customer, mine.id, [{ ...original, kind: 'SHARE_STOPPED' }]), {
    accepted: 1,
  });
  const rows = await api.prisma.sessionEvent.findMany({ where: { id: original.id } });
  assert.deepEqual(Object.fromEntries(rows.map(({ sessionId, kind }) => [sessionId, kind])), {
    [theirs.id]: 'SHARE_STARTED',
    [mine.id]: 'SHARE_STOPPED',
  });
});

test('a wrong clock cannot put an event outside the session', async () => {
  const host = await api.signIn();
  const session = await live(host);
  await report(session.customer, session.id, [
    event('SHARE_STARTED', { at: '1999-01-01T00:00:00Z' }),
    event('SHARE_STOPPED', { at: '2099-01-01T00:00:00+02:00' }),
  ]);
  const events = await timeline(host, session.id);
  assert.equal(events.find(({ kind }) => kind === 'SHARE_STARTED').at, session.createdAt);
  const latest = new Date(events.find(({ kind }) => kind === 'SHARE_STOPPED').at) - Date.now();
  assert.ok(latest > 50_000 && latest <= minute);
  const times = events.map(({ at }) => at);
  assert.deepEqual(times, [...times].sort(), 'the history is in order');
});

test('the last events are accepted for ten minutes after the end', async () => {
  const host = await api.signIn();
  const session = await live(host);
  await api.post(`/sessions/${session.id}/end`, { token: host.token, schema: null });
  const endedAgo = (ms) =>
    api.prisma.session.update({
      where: { id: session.id },
      data: { endedAt: new Date(Date.now() - ms), expiresAt: new Date(Date.now() - ms) },
    });
  await endedAgo(9 * minute);
  assert.deepEqual(await report(session.customer, session.id, [event('SHARE_STOPPED')]), {
    accepted: 1,
  });
  // The customer's token ends with the session, and still serves to say how it ended.
  const { iat: _iat, exp: _exp, iss: _iss, ...payload } = contents(session.customer);
  const expired = await api.sign(payload, { expiresIn: -60 });
  assert.deepEqual(await report(expired, session.id, [event('VOICE_ENDED')]), { accepted: 1 });
  await report(host.token, session.id, [event('RECORD_ENDED')]);

  await endedAgo(11 * minute);
  await report(session.customer, session.id, [event()], { status: 409 });
  await report(host.token, session.id, [event()], { status: 409 });
});

test('a session keeps at most two thousand reported events', async () => {
  const host = await api.signIn();
  const session = await live(host);
  await api.prisma.sessionEvent.createMany({
    data: Array.from({ length: 1_975 }, () => ({
      sessionId: session.id,
      id: randomUUID(),
      at: new Date(),
      actor: 'CUSTOMER',
      kind: 'SHARE_STARTED',
    })),
  });
  const batches = await Promise.all(
    Array.from({ length: 4 }, () =>
      report(
        session.customer,
        session.id,
        Array.from({ length: 20 }, () => event()),
      ),
    ),
  );
  assert.equal(
    batches.reduce((sum, { accepted }) => sum + accepted, 0),
    23,
  );
  assert.equal(await api.prisma.sessionEvent.count({ where: { sessionId: session.id } }), 2_000);
  await api.join(session.code);
  assert.equal(await api.prisma.sessionEvent.count({ where: { sessionId: session.id } }), 2_000);
  // How it ended is always written down.
  await api.post(`/sessions/${session.id}/end`, { token: host.token, schema: null });
  assert.equal((await timeline(host, session.id)).at(-1).kind, 'SESSION_ENDED');
});

test('each token reports only in its own session', async () => {
  const owner = await api.company();
  const [host, colleague] = [await api.member(owner), await api.member(owner)];
  const [session, other] = [await live(host), await live(host)];
  await report(session.customer, other.id, [event()], { status: 404 });
  await report(session.customer, other.code, [event()], { status: 404 });
  await report(session.customer, 'clh1234567890abcdefghijkl', [event()], { status: 404 });
  await report(session.customer, session.code, [event()]);
  // The history says what the technician who was there did, and nobody else.
  await report(colleague.token, session.id, [event()], { status: 403 });
  await report(owner.token, session.id, [event()], { status: 403 });
  await report((await api.company()).token, session.id, [event()], { status: 404 });
  await report(undefined, session.id, [event()], { status: 401 });
  const joined = await api.join(session.code);
  await report(joined.feedbackToken, session.id, [event()], { status: 401 });
});
