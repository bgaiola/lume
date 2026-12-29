const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  authSessionSchema,
  authenticatedUserSchema,
  invitationSchema,
  loginDevicesResponseSchema,
  requestMagicLinkResponseSchema,
} = require('@lume/protocol');

const {
  contents,
  eventually,
  newEmail,
  panel,
  startApi,
  technician,
  wait,
} = require('./support/api.cjs');

const day = 24 * 60 * 60 * 1000;
const chromeOnWindows =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const firefoxOnMac =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0';

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const me = (token, options = {}) =>
  api.get('/auth/me', { token, schema: authenticatedUserSchema, ...options });
const refresh = (options) =>
  api.send('POST', '/auth/refresh', { schema: authSessionSchema, ...options });
const devices = async (token) =>
  (await api.get('/auth/devices', { token, schema: loginDevicesResponseSchema })).devices;
const about = (actual, expected, margin = 5_000) =>
  assert.ok(Math.abs(new Date(actual) - expected) < margin, `${actual} is not about ${expected}`);

test('signing in leaves a cookie that only the API can use, and a token tied to it', async () => {
  const email = newEmail();
  const { code } = await api.askToEnter(email);
  const { body, headers } = await api.send('POST', '/auth/email-code', {
    body: { email, code },
    schema: authSessionSchema,
  });
  const [value, ...attributes] = headers.get('set-cookie').split('; ');
  assert.match(value, /^lume_session=[\w-]{43}$/);
  assert.deepEqual(attributes.filter((attribute) => !attribute.startsWith('Expires=')).sort(), [
    'HttpOnly',
    'Max-Age=2592000',
    'Path=/v1/auth',
    'SameSite=Strict',
  ]);
  const token = contents(body.accessToken);
  about(body.accessTokenExpiresAt, new Date(token.exp * 1000), 1);
  const stored = await api.prisma.loginSession.findUnique({ where: { id: token.sid } });
  assert.equal(stored.userId, body.user.id);
  about(stored.expiresAt, Date.now() + 30 * day);
  assert.ok(!JSON.stringify(stored).includes(value.split('=')[1]), 'only its digest is stored');
  assert.deepEqual(await me(body.accessToken), body.user);
});

test('in production the cookie only travels encrypted', async (t) => {
  const production = await startApi({
    database: api.database,
    env: { NODE_ENV: 'production', RATE_LIMIT_FACTOR: '1' },
  });
  t.after(() => production.stop());
  const email = newEmail();
  const { code } = await production.askToEnter(email);
  const { headers } = await production.send('POST', '/auth/email-code', {
    body: { email, code },
    schema: authSessionSchema,
  });
  assert.match(headers.get('set-cookie'), /; HttpOnly; Secure; SameSite=Strict$/);
});

test('the link signs in like the code does', async () => {
  const { token } = await api.askToEnter(newEmail());
  const { body, headers } = await api.send('POST', '/auth/magic-link/callback', {
    body: { token },
    schema: authSessionSchema,
  });
  assert.match(headers.get('set-cookie'), /^lume_session=/);
  assert.ok(contents(body.accessToken).sid);
});

test('the cookie gives a new token, only to a page of ours', async () => {
  const ana = await api.signIn();
  const { body, headers } = await refresh({ cookie: ana.cookie, headers: { origin: panel } });
  assert.deepEqual(body.user, ana.user);
  assert.equal(contents(body.accessToken).sid, contents(ana.token).sid);
  assert.ok(headers.get('set-cookie').startsWith(ana.cookie), 'the same sign-in goes on');
  await me(body.accessToken);
  for (const origin of [{}, { origin: 'https://other.example' }, { origin: 'null' }]) {
    const refused = await api.send('POST', '/auth/refresh', {
      cookie: ana.cookie,
      headers: origin,
      status: 403,
    });
    assert.equal(refused.headers.get('set-cookie'), null, 'another site cannot sign anybody out');
  }
  await refresh({ cookie: ana.cookie, headers: { origin: panel } });
});

test('a token that is still valid gives a new one without the cookie', async () => {
  const [ana, luis] = [await api.signIn(), await api.signIn()];
  const { body } = await refresh({ token: ana.token });
  assert.deepEqual(body.user, ana.user);
  // Two people in two tabs of one browser: each tab stays who it was.
  const tab = await refresh({
    token: ana.token,
    cookie: luis.cookie,
    headers: { origin: panel },
  });
  assert.equal(tab.body.user.id, ana.user.id);
  assert.equal(tab.headers.get('set-cookie'), null, 'and the other one keeps its cookie');
  await api.send('POST', '/auth/refresh', {
    token: ana.token,
    headers: { origin: 'https://other.example' },
    status: 403,
  });
});

test('with nothing valid to show, the cookie is taken away', async () => {
  const ana = await api.signIn();
  const sid = contents(ana.token).sid;
  const refusal = async (options) => {
    const { headers } = await api.send('POST', '/auth/refresh', {
      headers: { origin: panel },
      status: 401,
      ...options,
    });
    assert.match(
      headers.get('set-cookie'),
      /^lume_session=; Path=\/v1\/auth; Expires=Thu, 01 Jan 1970/,
    );
  };
  await refusal({});
  await refusal({ token: 'not-a-token' });
  await refusal({ cookie: 'lume_session=made-up' });
  await refusal({ cookie: `other=1; ${ana.cookie}x` });
  await api.prisma.loginSession.update({ where: { id: sid }, data: { expiresAt: new Date() } });
  await refusal({ cookie: ana.cookie });
  await refusal({ token: ana.token });
});

test('a sign-in lasts 30 days from its last use and 180 in all', async () => {
  const ana = await api.signIn();
  const id = contents(ana.token).sid;
  const set = (data) => api.prisma.loginSession.update({ where: { id }, data });
  const start = new Date(Date.now() - 100 * day);
  await set({ createdAt: start, lastUsedAt: start, expiresAt: new Date(Date.now() + day) });
  await refresh({ cookie: ana.cookie, headers: { origin: panel } });
  about(
    (await api.prisma.loginSession.findUnique({ where: { id } })).expiresAt,
    Date.now() + 30 * day,
  );

  const old = new Date(Date.now() - 170 * day);
  await set({ createdAt: old });
  const { headers } = await refresh({ cookie: ana.cookie, headers: { origin: panel } });
  about(
    (await api.prisma.loginSession.findUnique({ where: { id } })).expiresAt,
    old.getTime() + 180 * day,
  );
  const maxAge = Number(headers.get('set-cookie').match(/Max-Age=(\d+)/)[1]);
  assert.ok(Math.abs(maxAge - 10 * 86_400) < 10, 'the browser forgets it at the same time');
});

test('ordinary use of the API keeps the sign-in alive', async () => {
  const ana = await api.signIn();
  const id = contents(ana.token).sid;
  const lately = new Date(Date.now() - 3 * day);
  await api.prisma.loginSession.update({
    where: { id },
    data: { lastUsedAt: lately, expiresAt: new Date(Date.now() + day) },
  });
  await me(ana.token);
  await eventually(async () => {
    const row = await api.prisma.loginSession.findUnique({ where: { id } });
    return Date.now() - row.lastUsedAt < 60_000 && row.expiresAt - Date.now() > 29 * day;
  }, 'using the API did not count');
});

test('signing out works at once, whatever is presented', async () => {
  const ana = await api.signIn();
  const { headers } = await api.send('POST', '/auth/logout', {
    token: ana.token,
    cookie: ana.cookie,
    headers: { origin: panel },
    status: 204,
  });
  assert.match(headers.get('set-cookie'), /^lume_session=; /);
  await me(ana.token, { status: 401 });
  await api.post('/auth/refresh', { cookie: ana.cookie, headers: { origin: panel }, status: 401 });

  const byCookie = await api.signIn();
  await api.post('/auth/logout', {
    cookie: byCookie.cookie,
    headers: { origin: panel },
    status: 204,
  });
  await me(byCookie.token, { status: 401 });

  const byToken = await api.signIn();
  await api.post('/auth/logout', { token: byToken.token, status: 204 });
  await me(byToken.token, { status: 401 });

  await api.post('/auth/logout', { status: 204 });
  await api.post('/auth/logout', {
    token: 'nonsense',
    cookie: 'lume_session=nonsense',
    status: 204,
  });
  // A stranger's page gets the same answer and signs nobody out.
  const safe = await api.signIn();
  await api.post('/auth/logout', {
    cookie: safe.cookie,
    headers: { origin: 'https://other.example' },
    status: 204,
  });
  await me(safe.token);
});

test('an expired token still signs out the place it belonged to', async () => {
  const ana = await api.signIn();
  const { iat: _iat, exp: _exp, iss: _iss, ...payload } = contents(ana.token);
  const expired = await api.sign(payload, { expiresIn: -10 });
  await me(expired, { status: 401 });
  await api.post('/auth/logout', { token: expired, status: 204 });
  await me(ana.token, { status: 401 });
});

test('everybody sees where they are signed in and can close any of it', async () => {
  const here = await api.signIn(undefined, { 'user-agent': chromeOnWindows });
  const there = await api.signIn(here.email, { 'user-agent': firefoxOnMac });
  const app = await api.signIn(here.email, {
    'user-agent': chromeOnWindows,
    origin: 'http://tauri.localhost',
  });
  const list = await devices(here.token);
  assert.deepEqual(list.map(({ description, current }) => [description, current]).sort(), [
    ['Chrome en Windows', true],
    ['Firefox en Mac', false],
    ['Lume en Windows', false],
  ]);

  const stranger = await api.signIn();
  const mac = list.find(({ description }) => description === 'Firefox en Mac');
  await api.delete(`/auth/devices/${mac.id}`, { token: stranger.token, status: 404 });
  await me(there.token);
  await api.delete(`/auth/devices/${mac.id}`, { token: here.token, status: 204 });
  await me(there.token, { status: 401 });
  await api.delete(`/auth/devices/${mac.id}`, { token: here.token, status: 404 });

  const again = await api.signIn(here.email);
  await api.delete('/auth/devices', { token: here.token, status: 204 });
  await me(app.token, { status: 401 });
  await me(again.token, { status: 401 });
  assert.deepEqual(
    (await devices(here.token)).map(({ current }) => current),
    [true],
  );
  assert.equal((await devices(stranger.token)).length, 1, 'nobody else was signed out');
});

test('a token that names no sign-in is no token, because nobody could close it', async () => {
  const ana = await api.signIn();
  const { sid: _sid, iat: _iat, exp: _exp, iss: _iss, ...rest } = contents(ana.token);
  const loose = await api.sign(rest);
  await me(loose, { status: 401 });
  const { headers } = await api.send('POST', '/auth/refresh', { token: loose, status: 401 });
  assert.match(
    headers.get('set-cookie'),
    /^lume_session=; /,
    'nor is it exchanged for one that does',
  );
  assert.equal((await devices(ana.token)).length, 1);
  // The browser may still have its cookie, and that one is enough.
  const { body } = await refresh({ token: loose, cookie: ana.cookie, headers: { origin: panel } });
  assert.equal(contents(body.accessToken).sid, contents(ana.token).sid);
});

test('another site cannot sign a visitor in with its own link', async () => {
  const email = newEmail();
  const { code, token } = await api.askToEnter(email);
  const headers = { origin: 'https://other.example' };
  await api.post('/auth/magic-link/callback', { body: { token }, headers, status: 403 });
  await api.post('/auth/email-code', { body: { email, code }, headers, status: 403 });
  await api.post('/auth/magic-link/callback', { body: { token }, schema: authSessionSchema });
});

test('a token of a person who is gone, or that was tampered with, opens nothing', async () => {
  const ana = await api.signIn();
  const [header, , signature] = ana.token.split('.');
  const payload = Buffer.from(
    JSON.stringify({ ...contents(ana.token), sub: (await api.signIn()).user.id }),
  ).toString('base64url');
  await me(`${header}.${payload}.${signature}`, { status: 401 });
  const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url');
  await me(`${none}.${ana.token.split('.')[1]}.`, { status: 401 });
  const someoneElse = await api.signIn();
  await me(
    await api.sign({
      sub: someoneElse.user.id,
      email: someoneElse.email,
      organizationId: null,
      type: 'access',
      sid: contents(ana.token).sid,
    }),
    { status: 401 },
  );
  await api.prisma.user.delete({ where: { id: ana.user.id } });
  await me(ana.token, { status: 401 });
});

test('by invitation only, strangers get the same answer and no message', async (t) => {
  const { database } = api;
  const guests = await api.connected('Con invitados');
  const invited = newEmail('invitada');
  const invite = (email) =>
    api.post('/organizations/me/invitations', {
      token: guests.token,
      body: { email },
      status: 201,
      schema: invitationSchema,
    });
  await invite(invited);
  // A program may give sessions to anybody. Letting them in is for people to decide.
  const named = newEmail('nombrada');
  await api.openFrom(guests, { technician: technician(named) });
  const closed = await startApi({ database, env: { SIGNUP_MODE: 'invite' } });
  t.after(() => closed.stop());
  const ask = (email, options = {}) =>
    closed.send('POST', '/auth/magic-link', {
      body: { email },
      schema: requestMagicLinkResponseSchema,
      ...options,
    });
  const stranger = newEmail('desconocida');
  assert.deepEqual((await ask(stranger)).body, (await ask(guests.email)).body);
  const messages = (email) => closed.mail.to(email).filter(({ subject }) => /acceso/.test(subject));
  await eventually(() => messages(guests.email).length === 2, 'members still get in');
  await ask(invited);
  await eventually(() => messages(invited).length === 1, 'so do the people they invite');
  await ask(named);
  await wait(100);
  assert.deepEqual([messages(stranger).length, messages(named).length], [0, 0]);
  await invite(named);
  await ask(named);
  await eventually(() => messages(named).length === 1, 'and she does once she is invited');
  // The limit on requests must not tell them apart either.
  for (let i = 0; i < 4; i += 1) {
    await ask(stranger);
  }
  await ask(stranger, { status: 429 });
  // Not even a link from before the change creates the account.
  const { token } = await api.askToEnter(newEmail());
  await closed.post('/auth/magic-link/callback', { body: { token }, status: 401 });
});
