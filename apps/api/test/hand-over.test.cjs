const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, beforeEach, test } = require('node:test');
const {
  authenticatedUserSchema,
  connectCreateSessionResponseSchema,
  connectSessionResponseSchema,
  handOverPeopleResponseSchema,
  hostTokenResponseSchema,
  sessionDetailResponseSchema,
  sessionHandedOverSchema,
  sessionInfoResponseSchema,
} = require('@lume/protocol');
const { z } = require('zod');

const { contents, passOf, startApi } = require('./support/api.cjs');

const minute = 60_000;

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());
beforeEach(() => {
  api.signaling.mode = 'up';
});

const handOver = (from, key, to, options = {}) =>
  api.send('POST', `/sessions/${key}/hand-over`, {
    token: from.token,
    body: { userId: to.user?.id ?? to },
    schema: sessionDetailResponseSchema,
    ...options,
  });
const people = async (person, key, options = {}) =>
  (
    await api.get(`/sessions/${key}/hand-over`, {
      token: person.token,
      schema: handOverPeopleResponseSchema,
      ...options,
    })
  ).people?.map(({ name }) => name);
const enter = (token, key, options = {}) =>
  api.post(`/sessions/${key}/host-token`, { token, schema: hostTokenResponseSchema, ...options });
const handovers = (sessionId) =>
  api.prisma.sessionEvent.findMany({
    where: { sessionId, kind: 'HANDED_OVER' },
    orderBy: { seq: 'asc' },
  });
const stored = (id) => api.prisma.session.findUnique({ where: { id } });

async function called(person, name) {
  await api.patch('/users/me', {
    token: person.token,
    body: { name },
    schema: authenticatedUserSchema,
  });
  return person;
}
/** Berta runs it, and Marta and Pedro attend. */
async function team(open = (name) => api.company(name)) {
  const owner = await called(await open('Cocinas'), 'Berta Sanz');
  return {
    owner,
    marta: await called(await api.member(owner), 'Marta Ruiz'),
    pedro: await called(await api.member(owner), 'Pedro Gil'),
  };
}

test('a colleague goes on, and whoever handed it over cannot get back in', async () => {
  const { marta, pedro } = await team();
  const { session } = await api.openSession(marta);
  const customer = await api.join(session.code);
  assert.deepEqual(await people(marta, session.code), ['Berta Sanz', 'Pedro Gil']);

  const { body } = await handOver(marta, session.code, pedro);
  assert.equal(body.session.hostUserId, pedro.user.id);
  assert.equal(body.session.hostName, 'Pedro Gil');
  const { actor, kind, detail, at } = body.events.at(-1);
  assert.deepEqual(
    [actor, kind, detail],
    ['TECHNICIAN', 'HANDED_OVER', { from: 'Marta Ruiz', to: 'Pedro Gil' }],
  );
  assert.ok(Math.abs(Date.now() - Date.parse(at)) < minute);
  const [{ to, turn, secret }] = api.signaling.handovers(session.id);
  assert.deepEqual(sessionHandedOverSchema.parse({ to, turn }), { to: pedro.user.id, turn: 1 });
  assert.equal(secret, api.settings.SIGNALING_WEBHOOK_SECRET);

  await enter(marta.token, session.code, { status: 403 });
  await api.post(`/sessions/${session.id}/end`, { token: marta.token, status: 403 });
  const { hostToken } = await enter(pedro.token, session.code);
  assert.equal(contents(hostToken).sub, pedro.user.id);

  // The customer stays in the same seat, and reads who it is.
  const info = await api.get(`/sessions/${session.code}/info`, {
    schema: sessionInfoResponseSchema,
  });
  assert.equal(info.hostName, 'Pedro Gil');
  const back = await api.join(session.code, { previousToken: customer.joinToken });
  assert.equal(contents(back.joinToken).participant, contents(customer.joinToken).participant);

  // The answer got lost on its way, and the same is asked again.
  const again = await handOver(marta, session.code, pedro);
  assert.deepEqual(again.body, body);
  assert.equal(api.signaling.handovers(session.id).length, 1);
});

test('repeating the request that opened it does not give the seat of whoever goes on with it', async () => {
  const { marta, pedro } = await team();
  const again = { headers: { 'idempotency-key': randomUUID() } };
  const { session } = await api.openSession(marta, {}, again);
  assert.equal((await api.openSession(marta, {}, again)).session.id, session.id);
  await handOver(marta, session.id, pedro);
  await api.openSession(marta, {}, { ...again, status: 409 });

  // It came back, and then it was over.
  await handOver(pedro, session.id, marta);
  assert.equal((await api.openSession(marta, {}, again)).session.id, session.id);
  await api.post(`/sessions/${session.id}/end`, { token: marta.token, schema: z.any() });
  await api.openSession(marta, {}, { ...again, status: 409 });
});

test('whatever they ask for while it changes hands, their token is from before', async () => {
  const { owner, marta, pedro } = await team();
  const seat = (token) => {
    const { sub, turn } = contents(token);
    return { sub, turn };
  };
  const { session, hostToken } = await api.openSession(marta);
  assert.deepEqual(seat(hostToken), { sub: marta.user.id, turn: 0 });
  // Whoever hands it over waits for the company, and the technician does not.
  let release;
  const held = api.prisma.$transaction(
    (tx) =>
      new Promise((done, failed) => {
        tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${session.organizationId} FOR UPDATE`.catch(
          failed,
        );
        release = done;
      }),
    { timeout: 10_000 },
  );
  const handing = handOver(owner, session.id, pedro);
  await api.held();
  const late = await enter(marta.token, session.id);
  release();
  await Promise.all([held, handing]);

  const [told] = api.signaling.handovers(session.id);
  assert.deepEqual([told.to, told.turn], [pedro.user.id, 1]);
  assert.deepEqual(seat(late.hostToken), { sub: marta.user.id, turn: 0 });
  const { hostToken: theirs } = await enter(pedro.token, session.id);
  assert.deepEqual(seat(theirs), { sub: pedro.user.id, turn: 1 });
});

test('whoever runs the company can pass it on, or go on with it themselves', async () => {
  const { owner, marta, pedro } = await team();
  const admin = await called(await api.member(owner, 'ADMIN'), 'Ana Gil');
  const { session } = await api.openSession(marta);
  await handOver(admin, session.id, pedro);
  const { body } = await handOver(owner, session.id, owner);
  assert.equal(body.session.hostUserId, owner.user.id);
  assert.deepEqual(
    body.events.slice(1).map(({ detail }) => detail),
    [
      { from: 'Marta Ruiz', to: 'Pedro Gil', by: 'Ana Gil' },
      { from: 'Pedro Gil', to: 'Berta Sanz', by: 'Berta Sanz' },
    ],
  );
});

test('nobody else hands it over, and it never leaves the company', async () => {
  const { owner, marta, pedro } = await team();
  const [stranger, alone] = [await api.company('Otra'), await api.signIn()];
  const { session } = await api.openSession(marta);

  await handOver(pedro, session.id, owner, { status: 403 });
  await people(pedro, session.id, { status: 403 });
  for (const outsider of [stranger, alone]) {
    await handOver(outsider, session.id, outsider, { status: 404 });
    await people(outsider, session.id, { status: 404 });
    await handOver(marta, session.id, outsider, { status: 404 });
  }
  await handOver(marta, session.id, 'clh1234567890abcdefghijkl', { status: 404 });
  await handOver(marta, session.id, 'nobody', { status: 400 });
  await handOver({ token: 'nothing' }, session.id, owner, { status: 401 });

  const { session: own } = await api.openSession(alone);
  assert.deepEqual(await people(alone, own.id), []);
  await handOver(alone, own.id, pedro, { status: 404 });
  assert.equal((await stored(session.id)).hostUserId, marta.user.id);
  assert.deepEqual([await handovers(session.id), await handovers(own.id)], [[], []]);
  assert.equal(api.signaling.handovers(session.id).length, 0);
});

test('the link that a program gave stops working, and it gets no other', async () => {
  const { owner, marta, pedro } = await team((name) => api.connected(name));
  const named = { technician: { email: marta.email, name: 'Marta' } };
  const headers = { 'idempotency-key': 'ticket-7' };
  const opened = await api.openFrom(owner, named, { headers });
  const [id, link] = [opened.session.id, passOf(opened)];
  await enter(link, id);
  // A link is for being in the session. Deciding who attends it takes an account.
  await handOver({ token: link }, id, pedro, { status: 401 });
  await people({ token: link }, id, { status: 401 });

  await handOver(marta, id, pedro);
  await enter(link, id, { status: 401 });
  const refused = { token: owner.key, status: 409, schema: connectCreateSessionResponseSchema };
  await api.post(`/connect/sessions/${id}/technician-link`, refused);
  await api.openFrom(owner, named, { headers, status: 409 });
  const { session } = await api.get(`/connect/sessions/${id}`, {
    token: owner.key,
    schema: connectSessionResponseSchema,
  });
  assert.equal(session.technicianName, 'Pedro Gil');
});

test('a session for somebody from outside stays with them', async () => {
  const { owner, pedro } = await team((name) => api.connected(name));
  const { session } = await api.openFrom(owner);
  assert.deepEqual(await people(owner, session.id), []);
  await handOver(owner, session.id, pedro, { status: 409 });
  assert.equal((await stored(session.id)).hostName, 'Técnico del ERP');
});

test('one that is over is not handed over', async () => {
  const { marta, pedro } = await team();
  const { session: ended } = await api.openSession(marta);
  await api.post(`/sessions/${ended.id}/end`, { token: marta.token, schema: z.any() });
  await handOver(marta, ended.id, pedro, { status: 409 });
  const { session: late } = await api.openSession(marta);
  await api.prisma.session.update({
    where: { id: late.id },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  await handOver(marta, late.id, pedro, { status: 410 });
  assert.deepEqual([await handovers(ended.id), await handovers(late.id)], [[], []]);
});

test('whatever else happens at that instant, somebody of the company attends it or it is over', async () => {
  const { owner, marta, pedro } = await team();
  const any = { status: [200, 204, 403, 404, 409] };
  for (let round = 0; round < 8; round += 1) {
    const nuria = await api.member(owner);
    const { session } = await api.openSession(marta);
    if (round % 4 === 0) {
      // Whoever leaves already has it. Left to chance, this order hardly ever comes.
      await handOver(marta, session.id, nuria);
    }
    await Promise.all([
      handOver(marta, session.id, nuria, any),
      handOver(owner, session.id, pedro, any),
      api.send('DELETE', `/organizations/me/members/${nuria.user.id}`, {
        token: owner.token,
        ...any,
      }),
      round % 2
        ? api.send('POST', `/sessions/${session.id}/end`, {
            token: owner.token,
            schema: z.any(),
            ...any,
          })
        : undefined,
    ]);
    const now = await stored(session.id);
    const chain = await handovers(session.id);
    let attends = marta.user.id;
    for (const { detail } of chain) {
      assert.equal(detail.from, attends, 'each one receives it from the one before');
      attends = detail.to;
    }
    assert.equal(now.hostUserId, attends);
    // Nobody had used its code, so either end is possible.
    const isOver = ['ENDED', 'CANCELLED'].includes(now.status);
    assert.ok(isOver || attends !== nuria.user.id, 'given to somebody who left');
  }
});

test('what whoever handed it over was doing until then is still written down', async () => {
  const { marta, pedro, owner } = await team();
  const { session } = await api.openSession(marta);
  const { body } = await handOver(marta, session.id, pedro);
  const handed = Date.parse(body.events.at(-1).at);
  const report = (person, options = {}) =>
    api.post(`/sessions/${session.id}/events`, {
      token: person.token,
      body: {
        events: [
          { id: randomUUID(), at: new Date(handed + 5_000).toISOString(), kind: 'VOICE_ENDED' },
        ],
      },
      schema: z.object({ accepted: z.literal(1) }),
      ...options,
    });
  await report(marta);
  await report(owner, { status: 403 });
  const last = (await handOver(marta, session.id, pedro)).body.events.at(-1);
  assert.deepEqual([last.kind, last.at], ['VOICE_ENDED', new Date(handed).toISOString()]);

  // Long after, it is somebody else's session.
  const { session: old } = await api.openSession(pedro);
  await api.prisma.sessionEvent.create({
    data: {
      sessionId: old.id,
      id: randomUUID(),
      at: new Date(Date.now() - 11 * minute),
      actor: 'TECHNICIAN',
      kind: 'HANDED_OVER',
      detail: { from: marta.user.id, to: pedro.user.id },
    },
  });
  await api.post(`/sessions/${old.id}/events`, {
    token: marta.token,
    body: { events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'VOICE_ENDED' }] },
    status: 403,
  });
});

test('the record has no names of its own, so it forgets whoever erases their account', async () => {
  const { owner, marta, pedro } = await team();
  const { session } = await api.openSession(marta);
  await handOver(marta, session.id, pedro);
  const [{ detail }] = await handovers(session.id);
  assert.deepEqual(detail, { from: marta.user.id, to: pedro.user.id });

  await api.delete('/users/me', { token: marta.token, status: 204 });
  const expected = { from: 'Cuenta eliminada', to: 'Pedro Gil' };
  const { events } = await api.get(`/sessions/${session.id}`, {
    token: owner.token,
    schema: sessionDetailResponseSchema,
  });
  assert.deepEqual(events.at(-1).detail, expected);
  const copy = await api.get('/organizations/me/export', { token: owner.token, schema: z.any() });
  assert.deepEqual(copy.sessions[0].events.at(-1).detail, expected);
});

test('signaling being down does not leave it with nobody', async () => {
  const { marta, pedro } = await team();
  for (const mode of ['broken', 'silent']) {
    api.signaling.mode = mode;
    const { session } = await api.openSession(marta);
    const started = Date.now();
    await handOver(marta, session.id, pedro);
    assert.ok(Date.now() - started < 2_800, `${mode}: the technician waited too long`);
    assert.equal(api.signaling.handovers(session.id).length, 2, `${mode}: it is tried twice`);
    await enter(pedro.token, session.id);
  }
});
