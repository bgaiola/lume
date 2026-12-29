const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { listSessionsResponseSchema } = require('@lume/protocol');
const { PrismaClient } = require('@prisma/client');

const { contents, passOf, startApi } = require('./support/api.cjs');
const { apiDir, createDatabase, prisma } = require('./support/database.cjs');

const inProduction = [
  '20260429112027_init',
  '20260819125826_session_expiry',
  '20261130115324_single_use_login_links',
  '20261130154000_email_login_code',
];

/** The same migrations, only up to the ones production already has. */
async function schemaOfProduction(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lume-api-migrations-'));
  t.after(() => fs.rm(dir, { recursive: true }));
  const source = path.join(apiDir, 'prisma');
  await fs.copyFile(path.join(source, 'schema.prisma'), path.join(dir, 'schema.prisma'));
  await fs.mkdir(path.join(dir, 'migrations'));
  for (const name of ['migration_lock.toml', ...inProduction]) {
    await fs.cp(path.join(source, 'migrations', name), path.join(dir, 'migrations', name), {
      recursive: true,
    });
  }
  return path.join(dir, 'schema.prisma');
}

test('existing data survives the new migrations, and the old version keeps writing', async (t) => {
  const database = await createDatabase({ migrated: false });
  const db = new PrismaClient({ datasourceUrl: database.url, errorFormat: 'minimal' });
  t.after(async () => {
    await db.$disconnect();
    await database.drop();
  });
  await prisma(database.url, 'migrate', 'deploy', '--schema', await schemaOfProduction(t));

  // Two companies whose people arrived in an order that is not that of their ids.
  await db.$executeRaw`INSERT INTO "Organization" ("id", "name", "slug", "updatedAt")
    VALUES ('org-a', 'Empresa A', 'empresa-a', now()), ('org-b', 'Empresa B', 'empresa-b', now())`;
  await db.$executeRaw`INSERT INTO "User" ("id", "email", "createdAt", "updatedAt", "organizationId") VALUES
    ('a-late', 'late@example.invalid', '2026-06-02', now(), 'org-a'),
    ('z-first', 'first@example.invalid', '2026-06-01', now(), 'org-a'),
    ('b-twin-2', 'twin2@example.invalid', '2026-06-03', now(), 'org-b'),
    ('b-twin-1', 'twin1@example.invalid', '2026-06-03', now(), 'org-b'),
    ('alone', 'alone@example.invalid', '2026-05-01', now(), NULL)`;
  await db.$executeRaw`INSERT INTO "Session"
    ("id", "code", "status", "hostUserId", "organizationId", "clientName", "startedAt", "expiresAt", "updatedAt") VALUES
    ('s-1', 'AAAAA', 'ENDED', 'alone', NULL, 'Cliente de antes', now(), now(), now()),
    ('s-2', 'BBBBB', 'ACTIVE', 'z-first', 'org-a', NULL, now(), now() + interval '1 hour', now()),
    ('s-0', 'DDDDD', 'ENDED', 'alone', NULL, NULL, NULL, now(), now()),
    ('s-9', 'EEEEE', 'PENDING', 'alone', NULL, NULL, NULL, now(), now())`;

  await prisma(database.url, 'migrate', 'deploy');

  const people = await db.user.findMany({ orderBy: { email: 'asc' } });
  assert.deepEqual(
    people.map(({ email, role, joinedAt }) => [email.split('@')[0], role, joinedAt]),
    [
      ['alone', null, null],
      ['first', 'OWNER', null],
      ['late', 'TECHNICIAN', null],
      ['twin1', 'OWNER', null],
      ['twin2', 'TECHNICIAN', null],
    ],
    'nobody knows since when they are there',
  );
  assert.ok(
    people.every(({ guest }) => guest === false),
    'everybody who was here has an account',
  );
  const [alone, first, late] = people.map(({ id }) => id);
  const sessions = await db.session.findMany({ orderBy: { id: 'asc' } });
  assert.deepEqual(
    sessions.map(({ hostUserId }) => hostUserId),
    [alone, alone, first, alone],
  );
  assert.deepEqual(
    sessions.map(({ id, code, clientName, status, source, outcome, rating, hostName }) => [
      id,
      code,
      clientName,
      status,
      source,
      outcome,
      rating,
      hostName,
    ]),
    [
      ['s-0', 'DDDDD', null, 'CANCELLED', 'PANEL', null, null, null],
      ['s-1', 'AAAAA', 'Cliente de antes', 'ENDED', 'PANEL', null, null, null],
      ['s-2', 'BBBBB', null, 'ACTIVE', 'PANEL', null, null, null],
      ['s-9', 'EEEEE', null, 'PENDING', 'PANEL', null, null, null],
    ],
  );

  // While both versions run, the old one opens sessions and companies in the way it knows.
  await db.$executeRaw`INSERT INTO "Session" ("id", "code", "hostUserId", "expiresAt", "updatedAt")
    VALUES ('s-3', 'CCCCC', ${alone}, now(), now())`;
  await db.$executeRaw`INSERT INTO "Organization" ("id", "name", "slug", "updatedAt")
    VALUES ('org-c', 'Empresa C', 'empresa-c', now())`;
  await db.$executeRaw`UPDATE "User" SET "organizationId" = 'org-c' WHERE "id" = ${alone}`;
  await db.$executeRaw`INSERT INTO "User" ("id", "email", "updatedAt", "organizationId")
    VALUES ('late-c', 'late-c@example.invalid', now(), 'org-c')`;
  const place = async (id) => {
    const { role, joinedAt } = await db.user.findUnique({ where: { id } });
    return { role, joined: joinedAt && Math.abs(Date.now() - joinedAt) < 60_000 };
  };
  assert.deepEqual(await place(alone), { role: 'OWNER', joined: true });
  assert.deepEqual(await place('late-c'), { role: 'TECHNICIAN', joined: true });
  // Changing something else, as the old profile page does, leaves both alone.
  await db.$executeRaw`UPDATE "User" SET "name" = 'Ana' WHERE "id" IN (${alone}, ${late})`;
  await db.user.update({ where: { id: late }, data: { role: 'ADMIN' } });
  assert.deepEqual(await place(alone), { role: 'OWNER', joined: true });
  assert.deepEqual(await place(late), { role: 'ADMIN', joined: null });
  await db.$executeRaw`UPDATE "User" SET "organizationId" = NULL WHERE "id" = ${alone}`;
  assert.deepEqual(await place(alone), { role: null, joined: null });

  const invalid =
    await db.$queryRaw`SELECT indexrelid::regclass::text FROM pg_index WHERE NOT indisvalid`;
  assert.deepEqual(invalid, [], 'every index was finished');
});

test('whoever was already here keeps their history, under an id that says nothing', async (t) => {
  const database = await createDatabase({ migrated: false });
  let api;
  t.after(async () => {
    await api?.stop();
    await database.drop();
  });
  await prisma(database.url, 'migrate', 'deploy', '--schema', await schemaOfProduction(t));
  // As the version from before wrote them.
  await database.run(`INSERT INTO "Organization" ("id", "name", "slug", "updatedAt")
    VALUES ('cmjz0v3k80000qz7h3xw2e5r9', 'La de siempre', 'la-de-siempre', now())`);
  await database.run(`INSERT INTO "User" ("id", "email", "name", "updatedAt", "organizationId") VALUES
    ('cmjz0v3k80001qz7h3xw2e5r9', 'ana@example.invalid', 'Ana', now(), 'cmjz0v3k80000qz7h3xw2e5r9'),
    ('cmjz0v3k80002qz7h3xw2e5r9', 'luis@example.invalid', 'Luis', now(), NULL)`);
  await database.run(`INSERT INTO "Session"
    ("id", "code", "status", "hostUserId", "organizationId", "createdAt", "expiresAt", "updatedAt") VALUES
    ('cmjz0v3k80003qz7h3xw2e5r9', 'AAAAA', 'ENDED', 'cmjz0v3k80001qz7h3xw2e5r9',
      'cmjz0v3k80000qz7h3xw2e5r9', '2026-11-02', now(), now()),
    ('cmjz0v3k80004qz7h3xw2e5r9', 'BBBBB', 'ENDED', 'cmjz0v3k80002qz7h3xw2e5r9',
      NULL, '2026-11-01', now(), now())`);
  await prisma(database.url, 'migrate', 'deploy');

  api = await startApi({ database });
  const [ana, luis] = [
    await api.signIn('ana@example.invalid'),
    await api.signIn('luis@example.invalid'),
  ];
  const historyOf = async ({ token }) => {
    const { sessions } = await api.get('/sessions?mine=true', {
      token,
      schema: listSessionsResponseSchema,
    });
    return sessions.map(({ code, hostUserId, hostName }) => [code, hostUserId, hostName]);
  };
  assert.deepEqual(await historyOf(ana), [['AAAAA', ana.user.id, 'Ana']]);
  assert.deepEqual(await historyOf(luis), [['BBBBB', luis.user.id, 'Luis']]);
  assert.deepEqual([ana.user.role, luis.user.role], ['OWNER', null]);

  // A program that names them cannot tell them from somebody it has just brought.
  const program = await api.connected();
  const named = await api.openFrom(program);
  const shape = /^c[0-9a-f]{24}$/;
  for (const id of [contents(passOf(named)).sub, ana.user.id, luis.user.id]) {
    assert.match(id, shape);
  }
});

test('the migrations and the Prisma schema describe the same database', async (t) => {
  const database = await createDatabase();
  t.after(() => database.drop());
  // Exits with an error, and says what differs, when they do not.
  await prisma(
    database.url,
    'migrate',
    'diff',
    '--exit-code',
    '--from-url',
    database.url,
    '--to-schema-datamodel',
    'prisma/schema.prisma',
  );
});

test('what happened in a session can be neither changed nor quietly deleted', async (t) => {
  const database = await createDatabase();
  const db = new PrismaClient({ datasourceUrl: database.url, errorFormat: 'minimal' });
  t.after(async () => {
    await db.$disconnect();
    await database.drop();
  });
  const host = await db.user.create({ data: { email: 'ana@example.invalid' } });
  const open = (code) =>
    db.session.create({
      data: {
        code,
        hostUserId: host.id,
        expiresAt: new Date(),
        events: { create: { at: new Date(), actor: 'CUSTOMER', kind: 'CONTROL_DENIED' } },
      },
    });
  const [session, other] = [await open('AAAAA'), await open('BBBBB')];
  const refused = /SessionEvent is append-only/;
  const erasing = (statement) =>
    db.$transaction([db.$executeRaw`SET LOCAL lume.erase = 'on'`, statement]);

  const falsify = () => db.$executeRaw`UPDATE "SessionEvent" SET "kind" = 'CONTROL_ALLOWED'`;
  await assert.rejects(falsify(), refused);
  await assert.rejects(erasing(falsify()), refused, 'erasing does not allow changing');
  await assert.rejects(db.$executeRaw`DELETE FROM "SessionEvent"`, refused);
  await assert.rejects(db.$executeRaw`TRUNCATE "SessionEvent"`, refused);
  await assert.rejects(db.session.delete({ where: { id: session.id } }), refused);
  await assert.rejects(db.user.delete({ where: { id: host.id } }), refused);
  assert.equal(await db.sessionEvent.count({ where: { kind: 'CONTROL_DENIED' } }), 2);

  await erasing(db.session.delete({ where: { id: session.id } }));
  assert.deepEqual(
    (await db.sessionEvent.findMany()).map(({ sessionId }) => sessionId),
    [other.id],
  );
  // The permission ends with its transaction, also on a connection that is used again.
  for (let i = 0; i < 6; i += 1) {
    await assert.rejects(db.session.delete({ where: { id: other.id } }), refused);
  }
});
