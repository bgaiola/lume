const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const { eventually, newEmail, startApi, technician } = require('./support/api.cjs');

let api;
let retention;
before(async () => {
  api = await startApi();
  const { RetentionService } = require('../dist/modules/retention/retention.service');
  retention = api.app.get(RetentionService);
});
after(() => api.stop());

/** So many months ago, give or take some days. */
const ago = (months, days = 0) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  date.setUTCMonth(date.getUTCMonth() - months);
  return date;
};
let made = 0;
const sessions = (host, count, createdAt, data = {}) =>
  api.prisma.session.createManyAndReturn({
    data: Array.from({ length: count }, () => ({
      code: `#${(made += 1)}`,
      hostUserId: host.user.id,
      status: 'ENDED',
      createdAt,
      endedAt: createdAt,
      expiresAt: createdAt,
      ...data,
    })),
  });

test('sessions leave the history after two years, with everything about them', async () => {
  const host = await api.signIn();
  const [old] = await sessions(host, 1_200, ago(24, 2), { notes: 'x' });
  const [cancelled] = await sessions(host, 1, ago(30), { status: 'CANCELLED' });
  const [recent] = await sessions(host, 3, ago(24, -5));
  await api.prisma.sessionEvent.createMany({
    data: [old, cancelled, recent].map(({ id }) => ({
      sessionId: id,
      id: randomUUID(),
      at: new Date(),
      actor: 'CUSTOMER',
      kind: 'SHARE_STARTED',
    })),
  });
  const { session } = await api.openSession(host);
  const erased = await Promise.all([retention.runOnce(), retention.runOnce()]);
  assert.equal(erased[0] + erased[1], 1_201, 'two at once share the work');
  assert.equal(await api.prisma.session.count({ where: { hostUserId: host.user.id } }), 4);
  assert.deepEqual(
    (await api.prisma.sessionEvent.findMany({ where: { session: { hostUserId: host.user.id } } }))
      .map(({ sessionId }) => sessionId)
      .sort(),
    [recent.id, session.id].sort(),
  );
  assert.equal(await retention.runOnce(), 0);
});

test('sign-ins leave after a year, and what was only a way in when it expires', async () => {
  const owner = await api.company();
  const [old, recent] = [ago(12, 2), ago(11)];
  const signIn = (createdAt, digest) => ({
    userId: owner.user.id,
    digest: digest.repeat(64),
    description: 'Chrome en Windows',
    createdAt,
    expiresAt: createdAt,
  });
  await api.prisma.loginSession.createMany({ data: [signIn(old, 'a'), signIn(recent, 'b')] });
  const [over, valid] = [new Date(Date.now() - 1_000), new Date(Date.now() + 60_000)];
  await api.prisma.usedMagicLink.createMany({
    data: [
      { digest: 'c'.repeat(64), expiresAt: over },
      { digest: 'd'.repeat(64), expiresAt: valid },
    ],
  });
  const code = (email, expiresAt) => ({
    email,
    digest: randomUUID().replace(/-/g, '').repeat(2),
    codeHash: '0'.repeat(64),
    expiresAt,
  });
  await api.prisma.emailLoginCode.createMany({
    data: [code('gone@example.invalid', over), code('waiting@example.invalid', valid)],
  });
  const invitation = (email, expiresAt) => ({
    organizationId: owner.organization.id,
    email,
    role: 'TECHNICIAN',
    digest: randomUUID().replace(/-/g, '').repeat(2),
    expiresAt,
  });
  await api.prisma.invitation.createMany({
    data: [invitation('gone@example.invalid', over), invitation('waiting@example.invalid', valid)],
  });
  await retention.runOnce();
  const digests = (
    await api.prisma.loginSession.findMany({ where: { userId: owner.user.id } })
  ).map(({ digest }) => digest[0].repeat(64) === digest && digest[0]);
  assert.deepEqual(digests.filter(Boolean), ['b']);
  assert.deepEqual(
    (
      await api.prisma.usedMagicLink.findMany({
        where: { digest: { in: ['c', 'd'].map((x) => x.repeat(64)) } },
      })
    ).map(({ digest }) => digest[0]),
    ['d'],
  );
  const addresses = {
    where: { email: { in: ['gone@example.invalid', 'waiting@example.invalid'] } },
  };
  for (const table of [api.prisma.emailLoginCode, api.prisma.invitation]) {
    const left = (await table.findMany(addresses)).map(({ email }) => email);
    assert.deepEqual(left, ['waiting@example.invalid']);
  }
});

test('whoever erased their account leaves with the last of their sessions', async () => {
  const owner = await api.company();
  const [long, lately] = [await api.member(owner), await api.member(owner)];
  const forCompany = { organizationId: owner.organization.id };
  await sessions(long, 1, ago(30), forCompany);
  await sessions(lately, 1, ago(3), forCompany);
  for (const { token } of [long, lately]) {
    await api.delete('/users/me', { token, status: 204 });
  }
  const inTheirPlace = () =>
    api.prisma.user.findMany({
      where: { sessions: { some: forCompany } },
      include: { sessions: true },
    });
  const both = await inTheirPlace();
  assert.equal(both.length, 2, 'the history needs them');
  await retention.runOnce();
  const [left, ...more] = await inTheirPlace();
  assert.deepEqual([left.sessions.length, more], [1, []]);
  const ids = { in: both.map(({ id }) => id) };
  assert.equal(await api.prisma.user.count({ where: { id: ids } }), 1);
});

test('whoever was only named by a program leaves with the last session, unless they came in', async () => {
  const company = await api.connected();
  const [never, entered, lately] = ['nunca', 'entro', 'reciente'].map((name) => newEmail(name));
  const open = async (email) =>
    (await api.openFrom(company, { technician: technician(email) })).session.id;
  const old = [await open(never), await open(never), await open(entered), await open(lately)];
  await open(lately);
  await api.signIn(entered);
  await api.prisma.session.updateMany({
    where: { id: { in: old } },
    data: { createdAt: ago(30), endedAt: ago(30), status: 'ENDED' },
  });
  await retention.runOnce();
  const left = await api.prisma.user.findMany({
    where: { email: { in: [never, entered, lately] } },
    orderBy: { createdAt: 'asc' },
  });
  assert.deepEqual(
    left.map(({ email }) => email),
    [entered, lately],
  );
});

test('while another instance is at it, this one leaves it alone', async (t) => {
  const host = await api.signIn();
  await sessions(host, 1, ago(30));
  const other = new PrismaClient({ datasourceUrl: api.database.url });
  t.after(() => other.$disconnect());
  const { retentionLock } = require('../dist/modules/retention/retention.service');
  await other.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${retentionLock})::text`;
    assert.equal(await retention.runOnce(), 0);
  });
  assert.equal(await retention.runOnce(), 1);
});

test('it runs when the API starts, with the months of its configuration', async (t) => {
  const host = await api.signIn();
  await sessions(host, 1, ago(4));
  await sessions(host, 1, ago(2));
  const second = await startApi({
    database: api.database,
    env: { SESSION_RETENTION_MONTHS: '3' },
  });
  t.after(() => second.stop());
  await eventually(
    async () => (await api.prisma.session.count({ where: { hostUserId: host.user.id } })) === 1,
  );
});
