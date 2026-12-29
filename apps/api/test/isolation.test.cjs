const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const {
  connectCreateSessionResponseSchema,
  createApiKeyResponseSchema,
  invitationSchema,
} = require('@lume/protocol');

const { invitationToken, newEmail, passOf, startApi } = require('./support/api.cjs');

/**
 * Every route of the API, with the credentials it takes and, when it names
 * something, what another company gets for asking. A route missing here fails
 * the first test: decide who may call it before shipping it.
 */
const open = { open: true };
const routes = {
  'GET /health': open,
  'POST /v1/auth/magic-link': open,
  'POST /v1/auth/magic-link/callback': open,
  'POST /v1/auth/email-code': open,
  'POST /v1/auth/second-step/enter': open,
  'POST /v1/auth/logout': open,
  'POST /v1/auth/refresh': { by: ['person'] },
  'GET /v1/auth/me': { by: ['person'] },
  'GET /v1/auth/devices': { by: ['person'] },
  'DELETE /v1/auth/devices': { by: ['person'] },
  'DELETE /v1/auth/devices/:id': { by: ['person'], names: 'device', foreign: 404 },
  'GET /v1/auth/second-step': { by: ['person'] },
  'POST /v1/auth/second-step/setup': { by: ['person'] },
  'POST /v1/auth/second-step': {
    by: ['person'],
    body: { secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', code: '123456' },
  },
  'POST /v1/auth/second-step/recovery-codes': { by: ['person'], body: { code: '123456' } },
  'POST /v1/auth/second-step/off': { by: ['person'], body: { code: '123456' } },
  'GET /v1/users/me': { by: ['person'] },
  'PATCH /v1/users/me': { by: ['person'], body: { name: 'Intrusa' } },
  'GET /v1/users/me/export': { by: ['person'] },
  'DELETE /v1/users/me': { by: ['person'] },
  'POST /v1/organizations': { by: ['person'], body: { name: 'Otra más' } },
  'GET /v1/organizations/me': { by: ['person'] },
  'PATCH /v1/organizations/me': { by: ['person'], body: { name: 'Renombrada' } },
  'DELETE /v1/organizations/me': { by: ['person'] },
  'GET /v1/organizations/me/export': { by: ['person'] },
  'GET /v1/organizations/me/members': { by: ['person'] },
  'PATCH /v1/organizations/me/members/:userId': {
    by: ['person'],
    names: 'member',
    foreign: 404,
    body: { role: 'ADMIN' },
  },
  'DELETE /v1/organizations/me/members/:userId': { by: ['person'], names: 'member', foreign: 404 },
  'POST /v1/organizations/me/members/:userId/second-step/off': {
    by: ['person'],
    names: 'member',
    foreign: 404,
    body: {},
  },
  'GET /v1/organizations/me/invitations': { by: ['person'] },
  'POST /v1/organizations/me/invitations': { by: ['person'], body: { email: 'a@example.invalid' } },
  'DELETE /v1/organizations/me/invitations/:id': {
    by: ['person'],
    names: 'invitation',
    foreign: 404,
  },
  'GET /v1/organizations/me/api-keys': { by: ['person'] },
  'POST /v1/organizations/me/api-keys': { by: ['person'], body: { name: 'Clave' } },
  'DELETE /v1/organizations/me/api-keys/:id': { by: ['person'], names: 'apiKey', foreign: 404 },
  'GET /v1/invitations/:token': open,
  // Whoever holds the link knows of the invitation. Only its address may use it.
  'POST /v1/invitations/:token/accept': {
    by: ['person'],
    names: 'invitationToken',
    foreign: 403,
  },
  'POST /v1/sessions': { by: ['person'], body: {} },
  'GET /v1/sessions': { by: ['person'] },
  'GET /v1/sessions/stats': { by: ['person'] },
  'GET /v1/sessions/:key': { by: ['person', 'technician'], names: 'session', foreign: 404 },
  'PATCH /v1/sessions/:key': {
    by: ['person', 'technician'],
    names: 'session',
    foreign: 404,
    body: { summary: 'Cambiado' },
  },
  'POST /v1/sessions/:key/host-token': {
    by: ['person', 'technician'],
    names: 'session',
    foreign: 404,
  },
  'POST /v1/sessions/:key/end': { by: ['person', 'technician'], names: 'session', foreign: 404 },
  // A link is for being in the session. Deciding who attends it takes an account.
  'GET /v1/sessions/:key/hand-over': { by: ['person'], names: 'session', foreign: 404 },
  'POST /v1/sessions/:key/hand-over': {
    by: ['person'],
    names: 'session',
    foreign: 404,
    body: { userId: 'clh1234567890abcdefghijkl' },
  },
  'POST /v1/sessions/:key/events': {
    by: ['person', 'technician', 'customer'],
    names: 'session',
    foreign: 404,
    body: { events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'SHARE_STARTED' }] },
  },
  'POST /v1/sessions/internal/ended': { by: [], body: { sessionId: 'clh1234567890abcdefghijkl' } },
  'GET /v1/sessions/:code/info': open,
  'POST /v1/sessions/:code/join': open,
  'POST /v1/sessions/:code/rating': {
    by: ['feedback'],
    names: 'session',
    foreign: 404,
    body: { rating: 1 },
  },
  'POST /v1/connect/sessions': {
    by: ['apiKey'],
    body: { technician: { email: 'nuevo@example.invalid', name: 'Nuevo' } },
  },
  'GET /v1/connect/sessions': { by: ['apiKey'] },
  'GET /v1/connect/sessions/:id': { by: ['apiKey'], names: 'session', foreign: 404 },
  'POST /v1/connect/sessions/:id/end': { by: ['apiKey'], names: 'session', foreign: 404 },
  'POST /v1/connect/sessions/:id/technician-link': {
    by: ['apiKey'],
    names: 'session',
    foreign: 404,
  },
  'GET /v1/downloads/desktop/versions': open,
  'GET /v1/downloads/desktop/:platform': open,
};

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

/** A company in use: people, a key, an invitation, and a session with its customer inside. */
async function company(name) {
  const owner = await api.company(name);
  const worker = await api.member(owner);
  const [{ secret, apiKey }, invitation] = await Promise.all([
    api.post('/organizations/me/api-keys', {
      token: owner.token,
      body: { name: `Clave de ${name}` },
      status: 201,
      schema: createApiKeyResponseSchema,
    }),
    api.post('/organizations/me/invitations', {
      token: owner.token,
      body: { email: newEmail('invitada') },
      status: 201,
      schema: invitationSchema,
    }),
  ]);
  // Who attends owns another company. Their link must not open that one either.
  const outsider = await api.company('Vecina');
  const opened = await api.post('/connect/sessions', {
    token: secret,
    body: {
      technician: { email: outsider.email, name: 'x' },
      clientName: `Cliente de ${name}`,
      externalRef: `Ref de ${name}`,
    },
    status: 201,
    schema: connectCreateSessionResponseSchema,
  });
  const { session } = opened;
  const customer = await api.join(session.code);
  const technician = passOf(opened);
  const host = await api.post(`/sessions/${session.id}/host-token`, {
    token: technician,
    schema: null,
  });
  const device = await api.prisma.loginSession.findFirst({ where: { userId: worker.user.id } });
  await Promise.all([owner, worker].map(api.turnOnSecondStep));
  return {
    owner,
    organizationId: owner.organization.id,
    credentials: {
      person: owner.token,
      technician,
      customer: customer.joinToken,
      feedback: customer.feedbackToken,
      host: host.hostToken,
      link: (await api.askToEnter(owner.email)).token,
      secondStep: await api.sign({ sub: owner.user.id, type: 'second-step' }),
      // Of the owner, but without the sign-in that could be closed.
      loose: await api.sign({
        sub: owner.user.id,
        email: owner.email,
        organizationId: owner.organization.id,
        type: 'access',
      }),
      apiKey: secret,
    },
    things: {
      device: [device.id],
      member: [worker.user.id, owner.user.id],
      invitation: [invitation.id],
      invitationToken: [invitationToken(api.mail.to(invitation.email).at(-1))],
      apiKey: [apiKey.id],
      session: [session.id, session.code, session.code.toLowerCase()],
    },
  };
}

/** Everything a company has, as it is in the database. */
async function everythingOf({ organizationId }) {
  const where = { organizationId };
  const all = await Promise.all([
    api.prisma.organization.findMany({ where: { id: organizationId } }),
    api.prisma.user.findMany({ where, orderBy: { id: 'asc' } }),
    api.prisma.session.findMany({ where, orderBy: { id: 'asc' } }),
    api.prisma.sessionEvent.findMany({ where: { session: where }, orderBy: { seq: 'asc' } }),
    api.prisma.apiKey.findMany({ where }),
    api.prisma.invitation.findMany({ where }),
    api.prisma.loginSession.findMany({ where: { user: where }, orderBy: { id: 'asc' } }),
    api.prisma.secondStep.findMany({ where: { user: where }, orderBy: { userId: 'asc' } }),
  ]);
  const names = 'organization users sessions events keys invitations signIns secondSteps'.split(
    ' ',
  );
  return Object.fromEntries(names.map((name, i) => [name, all[i]]));
}

function call(route, thing, token, { body } = {}) {
  const [method, pattern] = route.split(' ');
  const path = pattern.replace(/:\w+/, encodeURIComponent(thing ?? 'nothing'));
  return fetch(api.origin + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
}

const closed = Object.entries(routes).filter(([, rule]) => !rule.open);

test('every route says here who may call it', () => {
  const { stack } = api.app.getHttpAdapter().getInstance().router;
  const registered = stack
    // What answers to every method is middleware, such as the log.
    .filter(({ route }) => route && Object.keys(route.methods).length === 1)
    .map(({ route }) => `${Object.keys(route.methods)[0].toUpperCase()} ${route.path}`);
  assert.deepEqual(registered.sort(), Object.keys(routes).sort());
});

test('each route takes its own credentials and none of the others', async () => {
  const { credentials, things } = await company('Confusa');
  for (const [route, rule] of closed) {
    for (const [kind, token] of [...Object.entries(credentials), ['none', undefined]]) {
      if (rule.by.includes(kind)) {
        continue;
      }
      for (const thing of things[rule.names] ?? [undefined]) {
        const { status } = await call(route, thing, token, rule);
        assert.equal(status, 401, `${route} with the credential "${kind}" answered ${status}`);
      }
    }
  }
});

test('another company gets nothing from any route, and changes nothing', async () => {
  const victim = await company('Víctima');
  const before = await everythingOf(victim);
  assert.ok(
    Object.values(before).every(({ length }) => length > 0),
    'there is something to lose',
  );
  const markers = [
    victim.organizationId,
    'Víctima',
    victim.owner.email,
    ...Object.entries(victim.things).flatMap(([name, ids]) =>
      name === 'invitationToken' ? [] : ids,
    ),
  ];

  for (const [route, rule] of closed) {
    for (const kind of rule.by) {
      // A new one each time: some routes use the intruder up.
      const intruder = await company('Intrusa');
      const token = intruder.credentials[kind];
      for (const thing of victim.things[rule.names] ?? [undefined]) {
        const response = await call(route, thing, token, rule);
        const text = await response.text();
        if (rule.foreign) {
          assert.equal(response.status, rule.foreign, `${route} as "${kind}": ${text}`);
          const unknown = await call(route, 'clh1234567890abcdefghijkl', token, rule);
          if (rule.foreign === 404) {
            assert.equal(unknown.status, 404);
            const { message } = await unknown.json();
            assert.equal(JSON.parse(text).message, message, `${route} tells them apart`);
          }
        } else {
          assert.ok(response.status < 500, `${route} as "${kind}": ${response.status}`);
          assert.notEqual(response.status, 401, `${route} as "${kind}": ${text}`);
        }
        // The address asked for is repeated in an error. Nothing else may appear.
        const said = JSON.stringify({ ...(text ? JSON.parse(text) : {}), path: undefined });
        for (const marker of markers) {
          assert.ok(!said.includes(marker), `${route} as "${kind}" mentions ${marker}: ${said}`);
        }
      }
    }
  }
  assert.deepEqual(await everythingOf(victim), before);
});
