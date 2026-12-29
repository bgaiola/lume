const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const {
  listSessionsResponseSchema,
  sessionSchema,
  sessionStatsResponseSchema,
} = require('@lume/protocol');
const { z } = require('zod');

const { eventually, startApi } = require('./support/api.cjs');

const endedSchema = z.object({ session: sessionSchema });

let api;
let sweeper;
before(async () => {
  api = await startApi();
  const { SessionSweeper } = require('../dist/modules/sessions/session-sweeper.service');
  sweeper = api.app.get(SessionSweeper);
});
after(() => api.stop());
beforeEach(() => {
  api.signaling.mode = 'up';
});

const end = (person, key, options = {}) =>
  api.send('POST', `/sessions/${key}/end`, {
    token: person.token,
    schema: endedSchema,
    ...options,
  });
const roomEmptied = (sessionId, options = {}) =>
  api.send('POST', '/sessions/internal/ended', {
    headers: { 'x-lume-signaling-secret': api.settings.SIGNALING_WEBHOOK_SECRET },
    body: { sessionId },
    status: 204,
    ...options,
  });
const endings = (sessionId) =>
  api.prisma.sessionEvent.findMany({ where: { sessionId, kind: 'SESSION_ENDED' } });
const stored = (id) => api.prisma.session.findUnique({ where: { id } });

test('ending a session tells signaling at once', async () => {
  const host = await api.signIn();
  const { session } = await api.openSession(host);
  await api.join(session.code);
  const { body } = await end(host, session.code);
  assert.equal(body.session.status, 'ENDED');
  assert.ok(body.session.endedAt);
  assert.deepEqual(api.signaling.ends(session.id), [
    {
      session: session.id,
      method: 'POST',
      secret: api.settings.SIGNALING_WEBHOOK_SECRET,
      reason: 'technician',
    },
  ]);
  const [event] = await endings(session.id);
  assert.deepEqual([event.actor, event.detail], ['TECHNICIAN', { reason: 'technician' }]);
  assert.equal(event.at.toISOString(), body.session.endedAt);

  const again = await end(host, session.id);
  assert.deepEqual(again.body, body, 'ending twice changes nothing');
  assert.equal((await endings(session.id)).length, 1);
});

test('a code that nobody used is not a session that happened', async () => {
  const host = await api.signIn();
  const open = async () => (await api.openSession(host)).session.id;
  const [ended, empty, expired] = [await open(), await open(), await open()];

  assert.equal((await end(host, ended)).body.session.status, 'CANCELLED');
  await roomEmptied(empty);
  await api.prisma.session.update({ where: { id: expired }, data: { expiresAt: new Date() } });
  await sweeper.runOnce();
  for (const id of [ended, empty, expired]) {
    const { status, startedAt, endedAt } = await stored(id);
    assert.deepEqual([status, startedAt], ['CANCELLED', null]);
    assert.ok(endedAt);
    assert.equal((await endings(id)).length, 1);
  }

  // Signaling is told of these ends as well, however late it hears of them.
  api.signaling.mode = 'broken';
  const untold = await open();
  await end(host, untold);
  assert.equal((await stored(untold)).endUntold, true);
  api.signaling.mode = 'up';
  await sweeper.runOnce();
  assert.equal((await stored(untold)).endUntold, false);

  const { session } = await api.openSession(host);
  await api.join(session.code);
  assert.equal((await end(host, session.id)).body.session.status, 'ENDED');
  const list = async (status) => {
    const { sessions } = await api.get(`/sessions?status=${status}`, {
      token: host.token,
      schema: listSessionsResponseSchema,
    });
    return sessions.map(({ id }) => id);
  };
  assert.deepEqual(await list('ENDED'), [session.id]);
  assert.deepEqual((await list('CANCELLED')).sort(), [ended, empty, expired, untold].sort());
  const figures = await api.get('/sessions/stats', {
    token: host.token,
    schema: sessionStatsResponseSchema,
  });
  assert.equal(figures.sessions, 1);
});

test('the host, or whoever runs the company, can end it', async () => {
  const owner = await api.company();
  const [admin, host, colleague] = [
    await api.member(owner, 'ADMIN'),
    await api.member(owner),
    await api.member(owner),
  ];
  const open = async () => (await api.openSession(host)).session.id;
  const id = await open();
  await end(colleague, id, { status: 403 });
  await end(await api.company(), id, { status: 404 });
  await end(await api.signIn(), id, { status: 404 });
  assert.equal((await stored(id)).status, 'PENDING');
  assert.equal(api.signaling.ends(id).length, 0);
  for (const person of [host, admin, owner]) {
    const session = await open();
    await end(person, session);
    assert.equal((await stored(session)).status, 'CANCELLED');
  }
});

test('signaling being down is not a reason to keep a session open', async () => {
  const host = await api.signIn();
  for (const mode of ['broken', 'silent']) {
    api.signaling.mode = mode;
    const { session } = await api.openSession(host);
    const started = Date.now();
    await end(host, session.id);
    const took = Date.now() - started;
    assert.ok(took < 2_800, `${mode}: the technician waited ${took} ms`);
    assert.ok((await stored(session.id)).endedAt);
    assert.equal(api.signaling.ends(session.id).length, 2, `${mode}: it is tried twice`);
  }
});

test('signaling reports an empty room, and is not told what it already knows', async () => {
  const { session } = await api.openSession(await api.signIn());
  await api.join(session.code);
  await roomEmptied(session.id);
  assert.equal((await stored(session.id)).status, 'ENDED');
  const [event] = await endings(session.id);
  assert.deepEqual([event.actor, event.detail], ['SYSTEM', { reason: 'empty' }]);
  assert.equal(api.signaling.ends(session.id).length, 0);
  await roomEmptied(session.id);
  await roomEmptied('clh1234567890abcdefghijkl');

  await roomEmptied(session.id, { headers: {}, status: 401 });
  await roomEmptied(session.id, { headers: { 'x-lume-signaling-secret': 'x' }, status: 401 });
  await roomEmptied('not an id', { status: 400 });
});

test('a session that nobody came back to ended when the last one left', async () => {
  const host = await api.signIn();
  const minute = 60_000;
  const startedAt = new Date(Date.now() - 30 * minute);
  const ended = async (since) => {
    const { session } = await api.openSession(host);
    await api.join(session.code);
    await api.prisma.session.update({ where: { id: session.id }, data: { startedAt } });
    await roomEmptied(session.id, { body: { sessionId: session.id, since } });
    const [event] = await endings(session.id);
    const { endedAt } = await stored(session.id);
    assert.equal(event.at.getTime(), endedAt.getTime());
    return endedAt.getTime();
  };
  const tenMinutesAgo = new Date(Date.now() - 10 * minute);
  assert.equal(await ended(tenMinutesAgo), tenMinutesAgo.getTime());
  // Whatever its clock says, no session ends before it starts, or later than now.
  assert.equal(await ended(new Date(Date.now() - 60 * minute)), startedAt.getTime());
  assert.ok((await ended(new Date(Date.now() + 60 * minute))) <= Date.now());
});

test('what signaling did not hear is told again once it is back', async () => {
  const host = await api.signIn();
  const [closed, late, heard] = [
    (await api.openSession(host)).session,
    (await api.openSession(host)).session,
    (await api.openSession(host)).session,
  ];
  await end(host, heard.id);
  await api.prisma.session.update({
    where: { id: late.id },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  api.signaling.mode = 'broken';
  await end(host, closed.id);
  await sweeper.runOnce();
  const told = () =>
    [closed, late, heard].map(({ id }) => api.signaling.ends(id).map(({ reason }) => reason));
  const [technician, expired] = [
    ['technician', 'technician'],
    ['expired', 'expired'],
  ];
  assert.deepEqual(told(), [technician, expired, ['technician']]);
  // While it is down there is no point in going through all of them.
  await sweeper.runOnce();
  assert.deepEqual(told(), [technician, expired, ['technician']]);

  api.signaling.mode = 'up';
  await sweeper.runOnce();
  const once = [[...technician, 'technician'], [...expired, 'expired'], ['technician']];
  assert.deepEqual(told(), once);
  await sweeper.runOnce();
  assert.deepEqual(told(), once);
});

test('the sweep ends what ran out of time, when it ran out', async () => {
  const host = await api.signIn();
  const [waiting, live, fine] = [
    (await api.openSession(host)).session,
    (await api.openSession(host)).session,
    (await api.openSession(host)).session,
  ];
  await api.join(live.code);
  const anHourAgo = new Date(Date.now() - 60 * 60_000);
  await api.prisma.session.updateMany({
    where: { id: { in: [waiting.id, live.id] } },
    data: { expiresAt: anHourAgo },
  });
  assert.equal(await sweeper.runOnce(), 2);
  for (const [{ id }, last] of [
    [waiting, 'CANCELLED'],
    [live, 'ENDED'],
  ]) {
    const { status, endedAt } = await stored(id);
    assert.deepEqual([status, endedAt], [last, anHourAgo]);
    const [event] = await endings(id);
    assert.deepEqual([event.actor, event.detail], ['SYSTEM', { reason: 'expired' }]);
    assert.deepEqual(
      api.signaling.ends(id).map(({ reason }) => reason),
      ['expired'],
    );
  }
  assert.equal((await stored(fine.id)).status, 'PENDING');
  assert.equal(await sweeper.runOnce(), 0);
});

test('the sweep takes on many sessions, and two at once share the work', async () => {
  const host = await api.signIn();
  const expiresAt = new Date(Date.now() - 1_000);
  await api.prisma.session.createMany({
    data: Array.from({ length: 450 }, (_, i) => ({
      code: `#${i}`,
      hostUserId: host.user.id,
      expiresAt,
    })),
  });
  const closed = await Promise.all([sweeper.runOnce(), sweeper.runOnce()]);
  assert.equal(closed[0] + closed[1], 450);
  assert.equal(
    await api.prisma.sessionEvent.count({
      where: { kind: 'SESSION_ENDED', session: { hostUserId: host.user.id } },
    }),
    450,
  );
});

test('three ways of ending at once leave one end', async () => {
  const host = await api.signIn();
  for (let round = 0; round < 10; round += 1) {
    const { session } = await api.openSession(host);
    await api.join(session.code);
    await api.prisma.session.update({
      where: { id: session.id },
      data: { expiresAt: new Date(Date.now() - 5_000) },
    });
    const answers = await Promise.all([
      end(host, session.id),
      sweeper.runOnce(),
      roomEmptied(session.id),
      end(host, session.code),
    ]);
    const events = await endings(session.id);
    assert.equal(events.length, 1);
    const { endedAt } = await stored(session.id);
    assert.equal(events[0].at.getTime(), endedAt.getTime());
    for (const { body } of [answers[0], answers[3]]) {
      assert.equal(body.session.endedAt, endedAt.toISOString(), 'everybody is told the same end');
    }
  }
});

test('the sweep starts with the API', async (t) => {
  const { session } = await api.openSession(await api.signIn());
  await api.prisma.session.update({
    where: { id: session.id },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  const second = await startApi({ database: api.database });
  t.after(() => second.stop());
  await eventually(async () => (await stored(session.id)).status === 'CANCELLED');
});
