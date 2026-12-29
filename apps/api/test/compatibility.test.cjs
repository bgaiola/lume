const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');

const { contents, startApi } = require('./support/api.cjs');

/**
 * The applications already installed (0.3.x), asking exactly as they do. They
 * cannot be updated from here, so these answers cannot lose anything.
 */
let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const app = { origin: 'http://tauri.localhost' };
async function ask(path, { body, token, method = body ? 'POST' : 'GET', headers = {} } = {}) {
  const response = await fetch(`${api.origin}/v1${path}`, {
    method,
    redirect: 'manual',
    credentials: 'include',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...app,
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  assert.equal(response.headers.get('access-control-allow-origin'), app.origin);
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
  return response;
}

test('the customer application joins sending nothing', async () => {
  const { session } = await api.openSession(await api.signIn());
  const info = await ask(`/sessions/${session.code}/info`);
  assert.equal(info.status, 200);
  const { code, hostName, status } = await info.json();
  assert.deepEqual([code, status, typeof hostName], [session.code, 'PENDING', 'string']);
  const joined = await ask(`/sessions/${session.code}/join`, { body: {} });
  assert.equal(joined.status, 200);
  const answer = await joined.json();
  assert.equal(answer.session.code, session.code);
  assert.equal(answer.signalingUrl, 'wss://signaling.lume.test');
  assert.ok(answer.iceServers.every(({ urls }) => urls.length > 0));
  // What the signaling service of today checks.
  const token = contents(answer.joinToken);
  assert.deepEqual(
    [token.type, token.sub, token.sessionCode, token.sessionId],
    ['session-join', `session-join:${session.id}`, session.code, session.id],
  );
});

test('the technician application signs in and works with its token alone', async () => {
  const { email, user: known } = await api.signIn();
  // After the update it still has a token that names no sign-in, and sends it
  // even when asking for a new one. It is told to sign in, once.
  const stale = await api.sign({ sub: known.id, email, organizationId: null, type: 'access' });
  assert.equal((await ask('/auth/me', { token: stale })).status, 401);
  assert.equal((await ask('/auth/magic-link', { body: { email }, token: stale })).status, 200);
  const { token } = api.readAccessMail(api.mail.to(email).at(-1));
  const entered = await ask('/auth/magic-link/callback', { body: { token }, token: stale });
  assert.equal(entered.status, 200);
  const { accessToken, accessTokenExpiresAt, user } = await entered.json();
  assert.ok(new Date(accessTokenExpiresAt) > new Date() && user.email === email);

  const opened = await ask('/sessions', { body: { clientName: 'Pilar' }, token: accessToken });
  assert.equal(opened.status, 201);
  const { session, hostToken, joinUrl } = await opened.json();
  assert.ok(joinUrl.endsWith(session.code));
  assert.equal(contents(hostToken).type, 'session-host');
  const again = await ask(`/sessions/${session.code}/host-token`, {
    method: 'POST',
    token: accessToken,
  });
  assert.equal(again.status, 200);
  const keys = Object.keys(await again.json());
  for (const key of ['hostToken', 'hostTokenExpiresAt', 'iceServers', 'signalingUrl']) {
    assert.ok(keys.includes(key));
  }
  const list = await ask('/sessions?limit=20', { token: accessToken });
  assert.equal((await list.json()).sessions[0].id, session.id);
  const ended = await ask(`/sessions/${session.id}/end`, { method: 'POST', token: accessToken });
  assert.equal((await ended.json()).session.status, 'CANCELLED', 'nobody used its code');
});

test('the browser is told that it may ask', async () => {
  const response = await fetch(`${api.origin}/v1/sessions`, {
    method: 'OPTIONS',
    headers: {
      ...app,
      'access-control-request-method': 'PATCH',
      'access-control-request-headers': 'authorization,content-type,idempotency-key',
    },
  });
  assert.equal(response.status, 204);
  assert.match(response.headers.get('access-control-allow-methods'), /PATCH.*DELETE|DELETE.*PATCH/);
  assert.match(response.headers.get('access-control-allow-headers'), /idempotency-key/);
  const other = await fetch(`${api.origin}/v1/sessions`, {
    method: 'OPTIONS',
    headers: { origin: 'https://other.example', 'access-control-request-method': 'GET' },
  });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

test('a request that makes no sense is the fault of whoever sends it', async () => {
  const send = (body, headers = {}) =>
    fetch(`${api.origin}/v1/auth/magic-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  for (const [answer, status] of [
    [await send('email=ana%40example.invalid', form), 400],
    [await fetch(`${api.origin}/v1/sessions/AAAA%00/info`), 400],
    [await send('{"email":'), 400],
    [await send(`{"email":"${'x'.repeat(200_000)}"}`), 413],
    [await send('{}', { 'content-encoding': 'nonsense' }), 415],
    [await fetch(`${api.origin}/v1/nothing/here`), 404],
    [await fetch(`${api.origin}/v1/sessions/%E0%A4%A/info`), 400],
  ]) {
    assert.equal(answer.status, status);
    const { statusCode, message, path, timestamp } = await answer.json();
    assert.equal(statusCode, status);
    assert.ok(message && path && timestamp);
  }
});

test('text that a database cannot store does not break anything, nor lose the rest', async () => {
  const host = await api.signIn();
  // A long name cut in the middle of an emoji leaves half of it.
  const { session } = await api.openSession(host, { clientName: 'Pilar \0Gómez \ud83d' });
  assert.equal(session.clientName, 'Pilar Gómez');
  await api.openSession(host, { clientName: '\0' }, { status: 400 });
  assert.equal((await api.openSession(host, { clientName: '👍' })).session.clientName, '👍');
});
