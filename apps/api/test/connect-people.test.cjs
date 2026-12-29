const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const {
  authenticatedUserSchema,
  connectSessionResponseSchema,
  hostTokenResponseSchema,
  listSessionsResponseSchema,
  membersResponseSchema,
  sessionDetailResponseSchema,
  sessionInfoResponseSchema,
  sessionStatsResponseSchema,
} = require('@lume/protocol');

const { contents, newEmail, passOf, startApi, technician } = require('./support/api.cjs');

/**
 * The people a program names. It gives each of them one session, with a link.
 * It does not put them in the company, and it does not get to know them.
 */
let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const me = (person) =>
  api.get('/auth/me', { token: person.token, schema: authenticatedUserSchema });
const rename = (person, name) =>
  api.patch('/users/me', { token: person.token, body: { name }, schema: authenticatedUserSchema });
const historyOf = async (person, query = '') =>
  (await api.get(`/sessions${query}`, { token: person.token, schema: listSessionsResponseSchema }))
    .sessions;
const detail = (token, id, options = {}) =>
  api.get(`/sessions/${id}`, { token, schema: sessionDetailResponseSchema, ...options });
const row = (id) => api.prisma.session.findUnique({ where: { id }, include: { hostUser: true } });
const somethingDone = () => ({
  events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'VOICE_STARTED' }],
});
const reasons = ({ id }) => api.signaling.ends(id).map(({ reason }) => reason);

test('somebody new gets a session, and no company', async () => {
  const company = await api.connected();
  const email = newEmail('erp');
  const { session } = await api.openFrom(company, { technician: { email, name: 'Rosa Díaz' } });
  const { hostUser, organizationId } = await row(session.id);
  assert.deepEqual(
    [hostUser.email, hostUser.name, hostUser.organizationId, hostUser.role],
    [email, 'Rosa Díaz', null, null],
  );
  assert.equal(organizationId, company.organization.id);
  const { members } = await api.get('/organizations/me/members', {
    token: company.token,
    schema: membersResponseSchema,
  });
  assert.deepEqual(
    members.map(({ id }) => id),
    [company.user.id],
  );
});

test('the link opens the session to whoever it is, and signing in does not', async () => {
  const company = await api.connected('La del programa');
  const elsewhere = await api.company('Otra');
  const people = {
    'somebody new': newEmail('nueva'),
    'somebody on their own': (await api.signIn()).email,
    'the owner of another company': elsewhere.email,
    'a technician of another company': (await api.member(elsewhere)).email,
  };
  for (const [who, email] of Object.entries(people)) {
    const place = await api.prisma.user.findUnique({ where: { email } });
    const opened = await api.openFrom(company, {
      technician: technician(email),
      clientName: 'Cliente de la empresa',
      externalRef: 'TCK-7',
    });
    const { id, code } = opened.session;

    // In their own panel they are who they were, and it is not there.
    const person = await api.signIn(email);
    assert.deepEqual(
      [person.user.organizationId, person.user.role],
      [place?.organizationId ?? null, place?.role ?? null],
      who,
    );
    const nothingOfIt = async () => {
      for (const reader of [person, elsewhere]) {
        assert.deepEqual(await historyOf(reader), [], who);
        assert.deepEqual(await historyOf(reader, '?mine=true'), [], who);
        const { sessions } = await api.get('/sessions/stats', {
          token: reader.token,
          schema: sessionStatsResponseSchema,
        });
        assert.equal(sessions, 0, who);
      }
      const { token } = person;
      for (const key of [id, code, code.toLowerCase()]) {
        await detail(token, key, { status: 404 });
        await api.patch(`/sessions/${key}`, { token, body: { summary: 'x' }, status: 404 });
        await api.post(`/sessions/${key}/events`, { token, body: somethingDone(), status: 404 });
        await api.post(`/sessions/${key}/host-token`, { token, status: 404 });
        await api.post(`/sessions/${key}/end`, { token, status: 404 });
      }
      const file = await fetch(`${api.origin}/v1/users/me/export`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.doesNotMatch(await file.text(), /Cliente de la empresa|TCK-7/);
    };
    await nothingOfIt();
    assert.equal((await row(id)).status, 'PENDING');

    // With the link they give it from beginning to end.
    const token = passOf(opened);
    const host = await api.post(`/sessions/${code}/host-token`, {
      token,
      schema: hostTokenResponseSchema,
    });
    assert.equal(host.session.id, id, who);
    await api.join(code);
    const { accepted } = await api.post(`/sessions/${id}/events`, {
      token,
      body: somethingDone(),
      schema: null,
    });
    assert.equal(accepted, 1);
    await api.post(`/sessions/${code}/end`, { token, schema: null });
    await api.patch(`/sessions/${id}`, {
      token,
      body: { outcome: 'RESOLVED', summary: 'Hecho' },
      schema: sessionDetailResponseSchema,
    });
    const seen = await detail(token, code);
    assert.deepEqual(await detail(company.token, id), seen, 'the company has it, with all of it');
    assert.deepEqual([seen.session.status, seen.session.outcome], ['ENDED', 'RESOLVED']);
    await nothingOfIt();
  }
});

test('a program learns nothing about the people it names', async () => {
  const company = await api.connected();
  const elsewhere = await api.company('Empresa Discreta');
  await rename(elsewhere, 'Nombre Privado');
  const ask = (email) => api.openFrom(company, { technician: { email, name: 'Según el ERP' } });
  const [known, unknown] = [await ask(elsewhere.email), await ask(newEmail('erp'))];

  const always = ({ session }) => {
    const { id, code, customerUrl, createdAt, expiresAt, ...rest } = session;
    assert.ok(id && code && customerUrl && createdAt && expiresAt);
    return rest;
  };
  assert.deepEqual(always(known), always(unknown), 'the answer is the same for both');
  // Nor by their ids: those made one after another would begin alike if they said when.
  const more = [await ask((await api.signIn()).email), await ask(newEmail('erp'))];
  const ids = [known, unknown, ...more].map((opened) => contents(passOf(opened)).sub);
  assert.deepEqual([...new Set(ids.map((id) => id.length))], [25]);
  assert.equal(new Set(ids.map((id) => id.slice(0, 6))).size, ids.length);

  const { id, code } = known.session;
  const answers = {
    program: await api.get(`/connect/sessions/${id}`, {
      token: company.key,
      schema: connectSessionResponseSchema,
    }),
    customer: await api.get(`/sessions/${code}/info`, { schema: sessionInfoResponseSchema }),
    joined: await api.join(code),
    list: await historyOf(company),
    company: await detail(company.token, id),
  };
  const names = [
    answers.program.session.technicianName,
    answers.customer.hostName,
    answers.joined.session.hostName,
    ...answers.list.map(({ hostName }) => hostName),
    answers.company.session.hostName,
  ];
  assert.deepEqual([...new Set(names)], ['Según el ERP']);
  assert.doesNotMatch(JSON.stringify(answers), /Nombre Privado|Discreta/);
  assert.ok(!JSON.stringify(answers).includes(elsewhere.organization.id));
  assert.equal((await me(elsewhere)).name, 'Nombre Privado', 'nor changes anything about them');
});

test('people of the company keep the name the company knows', async () => {
  const company = await api.connected();
  const admin = await api.member(company, 'ADMIN');
  await rename(admin, 'Marta Gil');
  const opened = await api.openFrom(company, {
    technician: { email: admin.email, name: 'M. GIL (SAT)' },
  });
  const { session } = opened;
  assert.equal(session.technicianName, 'Marta Gil');
  assert.equal(contents(passOf(opened)).sub, admin.user.id);
  assert.deepEqual(
    (await historyOf(admin, '?mine=true')).map(({ id, hostName }) => [id, hostName]),
    [[session.id, 'Marta Gil']],
    'and it is in their own panel',
  );
  const { name, role } = await me(admin);
  assert.deepEqual([name, role], ['Marta Gil', 'ADMIN']);
});

test('they enter the company when it invites them, and see what their role lets them', async () => {
  const company = await api.connected();
  const email = newEmail('erp');
  const own = (await api.openFrom(company, { technician: { email, name: 'Rosa Díaz' } })).session;
  const other = (await api.openFrom(company)).session;
  const rosa = await api.member(company, 'TECHNICIAN', email);
  assert.equal(rosa.user.name, 'Rosa Díaz');
  assert.deepEqual(
    (await historyOf(rosa)).map(({ id }) => id),
    [other.id, own.id],
  );
  assert.deepEqual(
    (await historyOf(rosa, '?mine=true')).map(({ id }) => id),
    [own.id],
  );
  const write = (id, options) =>
    api.patch(`/sessions/${id}`, {
      token: rosa.token,
      body: { summary: 'Visto' },
      schema: sessionDetailResponseSchema,
      ...options,
    });
  await write(own.id);
  await write(other.id, { status: 403 });
});

test('once they have been in the company, their links go when they do', async () => {
  const company = await api.connected();
  const elsewhere = await api.connected();
  const person = await api.signIn();
  await rename(person, 'Rosa');
  const who = { technician: { email: person.email, name: 'Rosa Díaz' } };
  const [over, open] = [await api.openFrom(company, who), await api.openFrom(company, who)];
  const outside = await api.openFrom(elsewhere, who);
  await api.post(`/sessions/${over.session.id}/end`, { token: passOf(over), schema: null });

  const rosa = await api.member(company, 'TECHNICIAN', person.email);
  for (const { session, ...link } of [over, open]) {
    // She is one of its people now, and has the name they all see.
    const seen = await detail(passOf(link), session.id);
    assert.equal(seen.session.hostName, 'Rosa');
  }
  await api.delete(`/organizations/me/members/${rosa.user.id}`, {
    token: company.token,
    status: 204,
  });
  for (const link of [over, open]) {
    const [token, { id }] = [passOf(link), link.session];
    await detail(token, id, { status: 401 });
    await api.patch(`/sessions/${id}`, { token, body: { notes: 'x' }, status: 401 });
    await api.post(`/sessions/${id}/host-token`, { token, status: 401 });
  }
  assert.equal((await detail(company.token, open.session.id)).session.status, 'CANCELLED');

  // What another company asked of her has nothing to do with it.
  const still = await detail(passOf(outside), outside.session.id);
  assert.deepEqual([still.session.status, still.session.hostName], ['PENDING', 'Rosa Díaz']);
  // And this one may ask her again, from outside.
  const again = await api.openFrom(company, who);
  assert.equal(again.session.technicianName, 'Rosa Díaz');
  await detail(passOf(again), again.session.id);
});

test('somebody new may be asked for several times at once', async () => {
  const [company, other] = [await api.connected(), await api.connected()];
  const who = technician();
  const opened = await Promise.all(
    [company, company, company, company, other, other].map((from, i) =>
      api.openFrom(from, { technician: who }, { headers: { 'idempotency-key': `TCK-${i % 3}` } }),
    ),
  );
  // 0, 1, 2 and 0 again from one company, and 1 and 2 from the other.
  assert.equal(new Set(opened.map(({ session }) => session.id)).size, 5);
  assert.equal(opened[3].session.id, opened[0].session.id);
  assert.equal(new Set(opened.map((one) => contents(passOf(one)).sub)).size, 1);
  assert.equal(await api.prisma.user.count({ where: { email: who.email } }), 1);
});

test('a key or a company that goes at that moment opens nothing', async () => {
  const goings = {
    key: (tx, { keyId }) => tx.apiKey.delete({ where: { id: keyId } }),
    company: (tx, { organization }) => tx.organization.delete({ where: { id: organization.id } }),
  };
  for (const [what, goes] of Object.entries(goings)) {
    for (const email of [newEmail('erp'), (await api.signIn()).email]) {
      const company = await api.connected();
      const people = await api.prisma.user.count();
      const answer = await api.prisma.$transaction(async (tx) => {
        await goes(tx, company);
        // The key is still good when it comes in. Whether it stays is not known yet.
        const asked = api.send('POST', '/connect/sessions', {
          token: company.key,
          body: { technician: technician(email) },
          status: [201, 401],
          schema: null,
        });
        await Promise.race([api.held(), asked]);
        return { asked };
      });
      assert.equal((await answer.asked).status, 401, what);
      const { id: hostUserId } = (await api.prisma.user.findUnique({ where: { email } })) ?? {};
      assert.equal(await api.prisma.user.count(), people, 'and nobody new is left behind');
      if (hostUserId) {
        assert.equal(await api.prisma.session.count({ where: { hostUserId } }), 0, what);
      }
    }
  }
});

test('undoing the company ends what others had open in it, and keeps their names', async () => {
  const company = await api.connected();
  const person = await api.signIn();
  await rename(person, 'Nombre Privado');
  const opened = await api.openFrom(company, {
    technician: { email: person.email, name: 'Rosa Díaz' },
    clientName: 'Pilar',
  });
  const { session } = opened;
  const own = (await api.openSession(company)).session;
  await api.join(session.code);
  await api.join(own.code);
  await api.delete('/organizations/me', {
    token: company.token,
    schema: authenticatedUserSchema,
  });

  const kept = await detail(company.token, session.id);
  assert.deepEqual(
    [kept.session.status, kept.session.hostUserId, kept.notes],
    ['ENDED', company.user.id, 'Atendida por: Rosa Díaz'],
  );
  assert.deepEqual(kept.events.at(-1).detail, { reason: 'departure' });
  assert.deepEqual(reasons(session), ['technician'], 'the customer is not left with a stranger');
  assert.equal((await detail(company.token, own.id)).session.status, 'ACTIVE');
  assert.deepEqual(reasons(own), []);
  assert.equal(kept.session.hostName, (await detail(company.token, own.id)).session.hostName);

  await detail(passOf(opened), session.id, { status: 401 });
  assert.deepEqual(await historyOf(person), []);
});

test('whoever erases their account leaves its sessions there, without any name', async () => {
  const company = await api.connected();
  const person = await api.signIn();
  const ask = () =>
    api.openFrom(company, { technician: { email: person.email, name: 'Rosa Díaz' } });
  const [over, open] = [await ask(), await ask()];
  await api.join(over.session.code);
  await api.post(`/sessions/${over.session.id}/end`, { token: passOf(over), schema: null });
  await api.join(open.session.code);
  api.signaling.calls.length = 0;
  await api.delete('/users/me', { token: person.token, status: 204 });

  for (const one of [over, open]) {
    const kept = await detail(company.token, one.session.id);
    assert.deepEqual([kept.session.hostName, kept.session.status], ['Cuenta eliminada', 'ENDED']);
    assert.doesNotMatch(JSON.stringify(await row(one.session.id)), /Rosa/);
    await detail(passOf(one), one.session.id, { status: 401 });
  }
  assert.deepEqual([reasons(over.session), reasons(open.session)], [[], ['technician']]);

  const again = await ask();
  assert.notEqual(contents(passOf(again)).sub, person.user.id, 'the program starts from nothing');
});

test('erasing an account and being given a session at once loses neither', async () => {
  const company = await api.connected();
  for (let round = 0; round < 12; round += 1) {
    const person = await api.signIn();
    const [, opened] = await Promise.all([
      api.delete('/users/me', { token: person.token, status: 204 }),
      api.openFrom(company, { technician: { email: person.email, name: 'Rosa Díaz' } }),
    ]);
    const { hostUser } = await row(opened.session.id);
    // Either it was hers and is nobody's now, or she had gone and this is somebody new.
    const hers = contents(passOf(opened)).sub === person.user.id;
    assert.equal(hostUser.name, hers ? 'Cuenta eliminada' : 'Rosa Díaz');
  }
});
