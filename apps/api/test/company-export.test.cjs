const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const {
  connectCreateSessionResponseSchema,
  createApiKeyResponseSchema,
  emailSchema,
  invitationSchema,
  isoDateStringSchema,
  organizationRoleSchema,
  organizationSchema,
  sessionDetailResponseSchema,
} = require('@lume/protocol');
const { z } = require('zod');

const { codeOf, invitationToken, newEmail, startApi } = require('./support/api.cjs');

/** The API has no other reader for this file, so its shape is written down here. */
const exportSchema = z.object({
  exportedAt: isoDateStringSchema,
  organization: organizationSchema,
  members: z.array(
    z.object({
      name: z.string().nullable(),
      email: emailSchema,
      role: organizationRoleSchema,
      since: isoDateStringSchema,
    }),
  ),
  invitations: z.array(
    z.object({ email: emailSchema, role: organizationRoleSchema, expiresAt: isoDateStringSchema }),
  ),
  apiKeys: z.array(
    z.object({
      name: z.string(),
      prefix: z.string(),
      createdAt: isoDateStringSchema,
      lastUsedAt: isoDateStringSchema.nullable(),
    }),
  ),
  sessions: z.array(sessionDetailResponseSchema),
});

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const take = (person, options = {}) =>
  api.send('GET', '/organizations/me/export', {
    token: person.token,
    schema: exportSchema,
    ...options,
  });
const detail = (person, id) =>
  api.get(`/sessions/${id}`, { token: person.token, schema: sessionDetailResponseSchema });
const invite = async (owner, email, body = {}) => {
  const invitation = await api.post('/organizations/me/invitations', {
    token: owner.token,
    body: { email, ...body },
    status: 201,
    schema: invitationSchema,
  });
  return { ...invitation, token: invitationToken(api.mail.to(email).at(-1)) };
};
const leave = (person) =>
  api.delete(`/organizations/me/members/${person.user.id}`, { token: person.token, status: 204 });
const clients = ({ body }) => body.sessions.map(({ session }) => session.clientName).sort();

test('a company takes everything of its own with it', async () => {
  const owner = await api.company('Talleres Ruiz');
  const luis = await api.member(owner);
  await api.patch('/users/me', { token: luis.token, body: { name: 'Luis Pérez' }, schema: null });
  const { apiKey, secret } = await api.post('/organizations/me/api-keys', {
    token: owner.token,
    body: { name: 'ERP' },
    status: 201,
    schema: createApiKeyResponseSchema,
  });
  const waiting = await invite(owner, newEmail('invitada'), { role: 'ADMIN' });
  await api.prisma.invitation.create({
    data: {
      organizationId: owner.organization.id,
      email: 'late@example.invalid',
      role: 'TECHNICIAN',
      digest: 'e'.repeat(64),
      expiresAt: new Date(Date.now() - 1_000),
    },
  });

  // A session with all that one can have, from the program of the company.
  const { session } = await api.post('/connect/sessions', {
    token: secret,
    body: {
      technician: { email: luis.email, name: 'x' },
      clientName: 'Pilar',
      externalRef: 'Ticket 7',
    },
    status: 201,
    schema: connectCreateSessionResponseSchema,
  });
  const customer = await api.join(session.code, { metadata: { os: 'Windows' } });
  await api.post(`/sessions/${session.id}/events`, {
    token: customer.joinToken,
    body: {
      events: [
        {
          id: randomUUID(),
          at: new Date().toISOString(),
          kind: 'FILE_TO_CUSTOMER',
          detail: { fileName: 'factura.pdf', fileSize: 7 },
        },
        { id: randomUUID(), at: new Date().toISOString(), kind: 'CONTROL_ALLOWED' },
      ],
    },
    schema: null,
  });
  await api.patch(`/sessions/${session.id}`, {
    token: luis.token,
    body: { notes: 'Volver el lunes', summary: 'Impresora', outcome: 'PENDING' },
    schema: null,
  });
  await api.post(`/sessions/${session.code}/rating`, {
    token: customer.feedbackToken,
    body: { rating: 4, comment: 'Muy amable' },
    status: 204,
  });
  // Enough to need several pages, and all of the same instant.
  await api.prisma.session.createMany({
    data: Array.from({ length: 1_030 }, (_, i) => ({
      code: codeOf(i),
      hostUserId: owner.user.id,
      organizationId: owner.organization.id,
      clientName: `Cliente ${i}`,
      createdAt: new Date('2026-05-04T10:00:00.123Z'),
      expiresAt: new Date(),
    })),
  });

  const { body, headers } = await take(owner);
  assert.match(headers.get('content-type'), /^application\/json/);
  assert.match(
    headers.get('content-disposition'),
    /^attachment; filename="lume-empresa-\d{4}-\d\d-\d\d\.json"$/,
  );
  assert.deepEqual(body.organization, owner.organization);
  assert.deepEqual(
    body.members.map(({ since: _, ...member }) => member),
    [
      { name: null, email: owner.email, role: 'OWNER' },
      { name: 'Luis Pérez', email: luis.email, role: 'TECHNICIAN' },
    ],
  );
  const { email, role, expiresAt } = waiting;
  assert.deepEqual(body.invitations, [{ email, role, expiresAt }], 'only what is still waiting');
  const [key] = body.apiKeys;
  assert.equal(body.apiKeys.length, 1);
  assert.deepEqual([key.name, key.prefix, key.createdAt], ['ERP', apiKey.prefix, apiKey.createdAt]);
  assert.ok(key.lastUsedAt);

  assert.equal(body.sessions.length, 1_031);
  assert.equal(new Set(body.sessions.map((item) => item.session.id)).size, 1_031);
  const [newest] = body.sessions;
  assert.deepEqual(newest, await detail(owner, session.id));
  assert.deepEqual(
    [newest.session.hostName, newest.notes, newest.session.rating, newest.ratingComment],
    ['Luis Pérez', 'Volver el lunes', 4, 'Muy amable'],
  );
  assert.deepEqual(newest.events.map(({ kind }) => kind).sort(), [
    'CONTROL_ALLOWED',
    'CUSTOMER_JOINED',
    'FILE_TO_CUSTOMER',
    'RATED',
    'SESSION_CREATED',
  ]);

  const written = JSON.stringify(body);
  const kept = await api.prisma.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } });
  for (const hidden of [secret, kept.digest, waiting.token]) {
    assert.ok(!written.includes(hidden), 'nothing that opens anything');
  }
});

test('it takes the work of who has left, and nothing of anybody else', async () => {
  const [ruiz, vega] = [await api.company('Ruiz'), await api.company('Vega')];
  const ana = await api.signIn();
  // From before having a company, so not even the company they run takes it.
  const { session: own } = await api.openSession(ruiz, { clientName: 'Privada de Ruiz' });
  await api.prisma.session.update({ where: { id: own.id }, data: { organizationId: null } });
  const erased = await api.member(ruiz);
  await api.openSession(ana, { clientName: 'Privada de Ana' });
  await api.openSession(vega, { clientName: 'De Vega' });
  // Ana works for one company, and then for the other.
  const move = async (owner) => {
    const { token } = await invite(owner, ana.email);
    await api.post(`/invitations/${token}/accept`, { token: ana.token, schema: null });
  };
  await move(ruiz);
  await api.openSession(ana, { clientName: 'De Ruiz, por Ana' });
  await leave(ana);
  await move(vega);
  await api.openSession(ana, { clientName: 'De Vega, por Ana' });
  await api.openSession(erased, { clientName: 'De Ruiz, por nadie' });
  await api.delete('/users/me', { token: erased.token, status: 204 });

  const [ofRuiz, ofVega] = [await take(ruiz), await take(vega)];
  assert.deepEqual(clients(ofRuiz), ['De Ruiz, por Ana', 'De Ruiz, por nadie']);
  assert.deepEqual(clients(ofVega), ['De Vega', 'De Vega, por Ana']);
  assert.deepEqual(
    ofRuiz.body.members.map(({ email }) => email),
    [ruiz.email],
  );
  assert.deepEqual(
    ofVega.body.members.map(({ email }) => email),
    [vega.email, ana.email],
  );
  const hosts = ofRuiz.body.sessions.map(({ session }) => session.hostName).sort();
  assert.deepEqual(hosts, [ana.email.split('@')[0], 'Cuenta eliminada'].sort());
  assert.ok(!JSON.stringify(ofRuiz.body).includes(vega.organization.id));
  assert.ok(!JSON.stringify(ofVega.body).includes(ruiz.organization.id));
});

test('it says since when each person is in the company, not since when they use Lume', async () => {
  const owner = await api.company();
  const ana = await api.signIn();
  const old = new Date('2026-01-02T03:04:05.678Z');
  await api.prisma.user.updateMany({
    where: { id: { in: [ana.user.id, owner.user.id] } },
    data: { createdAt: old },
  });
  // Whoever was in a company before that was written down.
  await api.prisma.user.update({ where: { id: owner.user.id }, data: { joinedAt: null } });
  const { token } = await invite(owner, ana.email);
  await api.post(`/invitations/${token}/accept`, { token: ana.token, schema: null });
  const { members } = (await take(owner)).body;
  const since = (person) => members.find(({ email }) => email === person.email).since;
  assert.ok(Math.abs(Date.now() - new Date(since(ana))) < 5_000);
  assert.equal(since(owner), old.toISOString());
});

test('only those who run the company take its data', async () => {
  const owner = await api.company();
  const [admin, technician] = [await api.member(owner, 'ADMIN'), await api.member(owner)];
  await take(admin);
  const refused = await take(technician, { status: 403 });
  assert.match(refused.body.message, /^Solo .*titular.*administración/);
  const nobody = await take(await api.signIn(), { status: 403 });
  assert.match(nobody.body.message, /empresa/);
});

test('a download that fails half way does not look finished', async (t) => {
  const owner = await api.company();
  const row = (_, i) => ({
    code: codeOf(50_000 + i),
    hostUserId: owner.user.id,
    organizationId: owner.organization.id,
    expiresAt: new Date(),
  });
  await api.prisma.session.createMany({ data: Array.from({ length: 700 }, row) });
  const query = api.prisma.$queryRaw;
  t.after(() => {
    api.prisma.$queryRaw = query;
  });
  let pages = 0;
  api.prisma.$queryRaw = function (text, ...values) {
    if (String(text.raw).includes('AS found') && (pages += 1) === 2) {
      return Promise.reject(new Error('the database went away'));
    }
    return query.call(this, text, ...values);
  };
  for (const path of ['/organizations/me/export', '/users/me/export']) {
    pages = 0;
    const response = await fetch(`${api.origin}/v1${path}`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    assert.equal(response.status, 200);
    await assert.rejects(response.text(), path);
    assert.equal(pages, 2);
  }
});

test('very busy sessions are read a few at a time, so that nobody can fill the memory', async (t) => {
  const owner = await api.company();
  const busy = 6;
  await api.prisma.session.createMany({
    data: Array.from({ length: 40 }, (_, i) => ({
      code: codeOf(90_000 + i),
      hostUserId: owner.user.id,
      organizationId: owner.organization.id,
      clientName: i < busy ? 'Con mucho' : 'Con poco',
      expiresAt: new Date(),
    })),
  });
  // As many as one session can have.
  await api.prisma.$executeRaw`
    INSERT INTO "SessionEvent" ("sessionId", "id", "at", "actor", "kind")
    SELECT s."id", n::text, now(), 'CUSTOMER', 'SHARE_STARTED'
    FROM "Session" AS s, generate_series(1, 2000) AS n
    WHERE s."organizationId" = ${owner.organization.id}
      AND (s."clientName" = 'Con mucho' OR n <= 3)`;
  const { findMany } = api.prisma.session;
  const together = [];
  t.after(() => {
    api.prisma.session.findMany = findMany;
  });
  api.prisma.session.findMany = async (query) => {
    const rows = await findMany(query);
    together.push(rows.reduce((sum, { events }) => sum + events.length, 0));
    return rows;
  };
  const { sessions } = (await take(owner)).body;
  const events = sessions.map((session) => session.events.length);
  assert.equal(events.filter((count) => count === 2_000).length, busy);
  assert.equal(events.filter((count) => count === 3).length, 40 - busy);
  assert.ok(together.length > 0 && Math.max(...together) <= 2_000, `${together}`);
});
