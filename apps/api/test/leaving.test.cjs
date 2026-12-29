const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  authSessionSchema,
  authenticatedUserSchema,
  connectCreateSessionResponseSchema,
  createApiKeyResponseSchema,
  createSessionResponseSchema,
  invitationSchema,
  listSessionsResponseSchema,
  membersResponseSchema,
  sessionDetailResponseSchema,
} = require('@lume/protocol');

const { invitationToken, newEmail, panel, startApi } = require('./support/api.cjs');

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const me = (person) =>
  api.get('/auth/me', { token: person.token, schema: authenticatedUserSchema });
const company = async (person) => {
  const { organizationId, role } = await me(person);
  return [organizationId, role];
};
const leave = (person, status = 204) =>
  api.delete(`/organizations/me/members/${person.user.id}`, { token: person.token, status });
const close = (person, options = {}) =>
  api.delete('/organizations/me', {
    token: person.token,
    schema: authenticatedUserSchema,
    ...options,
  });
const detail = (person, id, options = {}) =>
  api.get(`/sessions/${id}`, {
    token: person.token,
    schema: sessionDetailResponseSchema,
    ...options,
  });
const historyOf = async (person) =>
  (await api.get('/sessions', { token: person.token, schema: listSessionsResponseSchema }))
    .sessions;
const invite = async (owner, email) => {
  await api.post('/organizations/me/invitations', {
    token: owner.token,
    body: { email },
    status: 201,
    schema: invitationSchema,
  });
  return invitationToken(api.mail.to(email).at(-1));
};
const accept = (person, token, options = {}) =>
  api.post(`/invitations/${token}/accept`, {
    token: person.token,
    schema: authenticatedUserSchema,
    ...options,
  });
const newKey = async (person) =>
  (
    await api.post('/organizations/me/api-keys', {
      token: person.token,
      body: { name: 'ERP' },
      status: 201,
      schema: createApiKeyResponseSchema,
    })
  ).secret;

/* -------------------------------- Leaving --------------------------------- */

test('anybody leaves their company when they want, and stays signed in', async () => {
  const owner = await api.company();
  for (const role of ['TECHNICIAN', 'ADMIN', 'OWNER']) {
    const person = await api.member(owner, role);
    const { session } = await api.openSession(person, { clientName: `Cliente de ${role}` });
    await leave(person);

    assert.deepEqual(
      await company(person),
      [null, null],
      'the same token goes on, without company',
    );
    const { body } = await api.send('POST', '/auth/refresh', {
      cookie: person.cookie,
      headers: { origin: panel },
      schema: authSessionSchema,
    });
    assert.deepEqual([body.user.organizationId, body.user.role], [null, null]);

    // The rest is what happens to somebody who is removed.
    assert.deepEqual(await historyOf(person), []);
    await detail(person, session.id, { status: 404 });
    const kept = await detail(owner, session.id);
    assert.equal(kept.session.hostUserId, person.user.id);
    assert.equal(kept.session.status, 'CANCELLED');
    assert.deepEqual(kept.events.at(-1).detail, { reason: 'departure' });
    assert.deepEqual(
      api.signaling.ends(session.id).map(({ reason }) => reason),
      ['technician'],
    );
    await leave(person, 403);
  }
  const { members } = await api.get('/organizations/me/members', {
    token: owner.token,
    schema: membersResponseSchema,
  });
  assert.deepEqual(
    members.map(({ id }) => id),
    [owner.user.id],
  );
});

test('leaving is for oneself: a technician takes nobody else out', async () => {
  const owner = await api.company();
  const [one, other] = [await api.member(owner), await api.member(owner)];
  const elsewhere = await api.company();
  for (const target of [other, owner, elsewhere, { user: { id: 'made-up' } }]) {
    await api.delete(`/organizations/me/members/${target.user.id}`, {
      token: one.token,
      status: 403,
    });
  }
  assert.deepEqual(await company(other), [owner.organization.id, 'TECHNICIAN']);
});

test('the only owner stays, and is told how to go on', async () => {
  const owner = await api.company();
  assert.match((await leave(owner, 409)).message, /deshacerla/);
  await api.member(owner);
  assert.match((await leave(owner, 409)).message, /haz titular a otra persona/i);
  assert.deepEqual(await company(owner), [owner.organization.id, 'OWNER']);

  for (let round = 0; round < 5; round += 1) {
    const first = await api.company();
    const second = await api.member(first, 'OWNER');
    await api.member(first);
    const answers = await Promise.all(
      [first, second].map((person) =>
        api.send('DELETE', `/organizations/me/members/${person.user.id}`, {
          token: person.token,
          status: [204, 409],
        }),
      ),
    );
    assert.deepEqual(answers.map(({ status }) => status).sort(), [204, 409], 'also both at once');
  }
});

/* --------------------------------- Closing -------------------------------- */

test('whoever is alone in a company undoes it, and can join another', async () => {
  const ana = await api.company('La de Ana');
  const { session } = await api.openSession(ana, { clientName: 'Pilar' });
  await api.join(session.code);
  const secret = await newKey(ana);
  const waiting = await invite(ana, newEmail('nadie'));
  const other = await api.company('La grande');
  const invitation = await invite(other, ana.email);
  await accept(ana, invitation, { status: 409 });

  const before = await me(ana);
  assert.deepEqual(await close(ana), { ...before, organizationId: null, role: null });
  assert.deepEqual(await company(ana), [null, null], 'and stays signed in');
  assert.equal(await api.prisma.organization.count({ where: { id: ana.organization.id } }), 0);
  await api.get('/connect/sessions', { token: secret, status: 401 });
  await api.get(`/invitations/${waiting}`, { status: 404 });

  // Her sessions go on being hers, also the one she is in.
  assert.deepEqual(
    (await historyOf(ana)).map(({ id }) => id),
    [session.id],
  );
  assert.equal((await detail(ana, session.id)).session.status, 'ACTIVE');
  assert.deepEqual(api.signaling.ends(session.id), []);

  assert.equal((await accept(ana, invitation)).organizationId, other.organization.id);
  assert.equal((await detail(ana, session.id)).session.organizationId, null);
  await detail(other, session.id, { status: 404 });
  await close(await api.signIn(), { status: 403 });
});

test('nobody undoes a company with more people in it', async () => {
  const owner = await api.company();
  const people = [owner, await api.member(owner, 'ADMIN'), await api.member(owner)];
  for (const person of people) {
    assert.match((await close(person, { status: 409 })).message, /más personas/);
  }
  assert.deepEqual(await company(owner), [owner.organization.id, 'OWNER']);
});

test('what others gave for a company does not go back to them when it is undone', async () => {
  const owner = await api.company();
  const [left, erased] = [await api.member(owner), await api.member(owner)];
  await api.patch('/users/me', {
    token: left.token,
    body: { name: 'Luis Pérez' },
    schema: authenticatedUserSchema,
  });
  const byLeft = (await api.openSession(left, { clientName: 'De Luis' })).session;
  await api.patch(`/sessions/${byLeft.id}`, {
    token: owner.token,
    body: { notes: 'Cobrar la visita' },
    schema: sessionDetailResponseSchema,
  });
  const byErased = (await api.openSession(erased, { clientName: 'De otra persona' })).session;
  await leave(left);
  await api.delete('/users/me', { token: erased.token, status: 204 });
  await close(owner);

  assert.deepEqual(await historyOf(left), []);
  assert.equal((await historyOf(owner)).length, 2);
  const [first, second] = [await detail(owner, byLeft.id), await detail(owner, byErased.id)];
  assert.equal(first.session.hostUserId, owner.user.id);
  assert.equal(first.notes, 'Cobrar la visita\n\nAtendida por: Luis Pérez');
  assert.equal(second.notes, 'Atendida por: Cuenta eliminada');
});

test('undoing a company while opening a session in it', async () => {
  const owner = await api.company();
  const { token } = owner;
  const [undone, opened] = await api.prisma
    .$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${owner.user.id} FOR UPDATE`;
      const opening = api.send('POST', '/sessions', {
        token,
        body: {},
        status: [201, 409],
        schema: createSessionResponseSchema,
      });
      await api.held(1);
      const undoing = api.send('DELETE', '/organizations/me', {
        token,
        schema: authenticatedUserSchema,
      });
      await api.held(2);
      return [undoing, opening];
    })
    .then((both) => Promise.all(both));
  assert.equal(undone.body.organizationId, null);
  assert.deepEqual(
    (await historyOf(owner)).map(({ id, organizationId }) => [id, organizationId]),
    opened.status === 201 ? [[opened.body.session.id, null]] : [],
  );
});

test('undoing a company while somebody who worked for it erases their account', async () => {
  const owner = await api.company();
  const former = await api.member(owner);
  const { session } = await api.openSession(former, { clientName: 'Pilar' });
  await leave(former);
  const both = await api.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${former.user.id} FOR UPDATE`;
    const erasing = api.delete('/users/me', { token: former.token, status: 204 });
    await api.held(1);
    const undoing = close(owner);
    await api.held(2);
    return [erasing, undoing];
  });
  await Promise.all(both);
  const kept = await detail(owner, session.id);
  assert.deepEqual(
    [kept.session.hostUserId, kept.notes],
    [owner.user.id, 'Atendida por: Cuenta eliminada'],
  );
});

test('undoing a company and joining it at once leaves nobody in between', async () => {
  for (let round = 0; round < 8; round += 1) {
    const owner = await api.company();
    const guest = await api.signIn();
    const invitation = await invite(owner, guest.email);
    const secret = await newKey(owner);
    const technician = { email: newEmail('del-erp'), name: 'Del ERP' };
    const [undone, , opened] = await Promise.all([
      api.send('DELETE', '/organizations/me', {
        token: owner.token,
        status: [200, 409],
        schema: authenticatedUserSchema,
      }),
      api.send('POST', `/invitations/${invitation}/accept`, {
        token: guest.token,
        status: [200, 404],
        schema: authenticatedUserSchema,
      }),
      api.send('POST', '/connect/sessions', {
        token: secret,
        body: { technician },
        status: [201, 401],
        schema: connectCreateSessionResponseSchema,
      }),
    ]);
    const named = await api.prisma.user.findUnique({
      where: { email: technician.email },
      include: { sessions: true },
    });
    const people = [await company(owner), await company(guest)];
    if (undone.status === 200) {
      assert.deepEqual(people, [
        [null, null],
        [null, null],
      ]);
      // Its program came too late, or in time for a session that is the owner's now.
      assert.deepEqual(
        named && [named.organizationId, named.sessions],
        opened.status === 201 ? [null, []] : null,
      );
    } else {
      assert.equal(people[0][1], 'OWNER');
    }
  }
});
