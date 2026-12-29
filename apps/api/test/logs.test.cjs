const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const { test } = require('node:test');

const {
  environment,
  invitationToken,
  newEmail,
  readAccessMail,
  wait,
} = require('./support/api.cjs');
const { apiDir, createDatabase } = require('./support/database.cjs');
const { startMail, startSignaling } = require('./support/servers.cjs');

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

test('in production, using every part of Lume leaves no secret in the log, nor who it was', async (t) => {
  const [database, mail, signaling, port] = await Promise.all([
    createDatabase(),
    startMail(),
    startSignaling(),
    freePort(),
  ]);
  t.after(() => database.drop());
  const env = {
    ...environment({ database, mail, signaling }),
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    LOG_LEVEL: 'trace',
    RATE_LIMIT_FACTOR: '1',
    PORT: String(port),
  };
  const child = spawn(process.execPath, ['dist/main.js'], { cwd: apiDir, env });
  t.after(() => child.kill('SIGKILL'));
  let log = '';
  for (const pipe of [child.stdout, child.stderr]) {
    pipe.on('data', (data) => (log += data));
  }
  const origin = `http://127.0.0.1:${port}`;
  for (
    let i = 0;
    !(await fetch(`${origin}/health`).then(
      (r) => r.ok,
      () => false,
    ));
    i += 1
  ) {
    assert.ok(i < 200 && child.exitCode === null, `it did not start: ${log}`);
    await wait(50);
  }

  const secrets = {};
  const requests = [];
  async function ask(method, path, { token, body, headers, status = 200 } = {}) {
    requests.push(path);
    const response = await fetch(`${origin}/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.7',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, `${method} ${path}: ${text}`);
    return { headers: response.headers, ...(text ? JSON.parse(text) : {}) };
  }
  async function enter(email) {
    await ask('POST', '/auth/magic-link', { body: { email } });
    const { code, token } = readAccessMail(mail.to(email).at(-1));
    const session = await ask('POST', '/auth/email-code', { body: { email, code } });
    Object.assign(secrets, {
      [`access code of ${email}`]: code,
      [`link of ${email}`]: token,
      [`access token of ${email}`]: session.accessToken,
      [`cookie of ${email}`]: session.headers.get('set-cookie').match(/lume_session=([\w-]+)/)[1],
    });
    return session.accessToken;
  }

  const boss = newEmail('propietaria');
  const owner = await enter(boss);
  await ask('POST', '/organizations', { token: owner, body: { name: 'Empresa' }, status: 201 });
  const { secret: key } = await ask('POST', '/organizations/me/api-keys', {
    token: owner,
    body: { name: 'ERP' },
    status: 201,
  });
  const guest = newEmail('invitada');
  await ask('POST', '/organizations/me/invitations', {
    token: owner,
    body: { email: guest },
    status: 201,
  });
  const invitation = invitationToken(mail.to(guest).at(-1));
  await ask('GET', `/invitations/${invitation}`);
  await ask('POST', `/invitations/${invitation}/accept`, { token: await enter(guest) });
  await ask('GET', `/invitations/${invitation}`, { status: 404 });

  const { session, technicianUrl } = await ask('POST', '/connect/sessions', {
    token: key,
    body: { technician: { email: guest, name: 'Ana' }, clientName: 'ClienteSecreto' },
    headers: { 'idempotency-key': 'unique-idempotency-key' },
    status: 201,
  });
  const technician = new URL(technicianUrl).hash.split('=')[1];
  await ask('GET', `/sessions/${session.code}/info`);
  const joined = await ask('POST', `/sessions/${session.code}/join`, { body: {} });
  const host = await ask('POST', `/sessions/${session.code}/host-token`, { token: technician });
  await ask('POST', `/sessions/${session.code.toLowerCase()}/events`, {
    token: joined.joinToken,
    body: { events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'SHARE_STARTED' }] },
  });
  await ask('GET', '/sessions?q=ClienteSecreto', { token: owner });
  signaling.mode = 'broken';
  await ask('POST', `/sessions/${session.id}/end`, { token: technician });
  await ask('POST', `/sessions/${session.code}/rating`, {
    token: joined.feedbackToken,
    body: { rating: 5 },
    status: 204,
  });
  await ask('GET', `/sessions/${session.code}/info`, { status: 409 });
  await ask('GET', `/users/me?token=${owner}`, { token: 'wrong', status: 401 });
  mail.failing = true;
  const unlucky = newEmail('sin-correo');
  await ask('POST', '/auth/magic-link', { body: { email: unlucky }, status: 503 });
  // An error nobody expected is written down in full, and still says nothing it should not.
  await database.run(`ALTER TABLE "SessionEvent" RENAME TO "Elsewhere"`);
  await ask('GET', `/sessions/${session.code}`, { token: technician, status: 500 });

  child.kill('SIGTERM');
  await once(child, 'exit');
  Object.assign(secrets, {
    'API key': key,
    invitation: invitation,
    'technician link': technician,
    'join token': joined.joinToken,
    'feedback token': joined.feedbackToken,
    'host token': host.hostToken,
    'session code': session.code,
    'relay password': env.TURN_PASSWORD,
    'signaling secret': env.SIGNALING_WEBHOOK_SECRET,
    'token secret': env.JWT_SECRET,
    'link secret': env.MAGIC_LINK_SECRET,
    'mail key': env.RESEND_API_KEY,
    'idempotency key': 'unique-idempotency-key',
    'what was searched for': 'ClienteSecreto',
    'address of the visitor': '203.0.113.7',
    'e-mail of the owner': boss,
    'e-mail of the guest': guest,
    'e-mail that failed': unlucky,
  });
  const entries = log
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  const urls = entries.map(({ req }) => req?.url).filter(Boolean);
  assert.ok(urls.length >= requests.length, 'every request is in the log');
  assert.ok(
    entries.some(({ level }) => level >= 50),
    'and so is the failure',
  );
  assert.ok(log.includes(session.id), 'with the id of the session, to follow a case');
  assert.ok(urls.every((url) => !url.includes('?')));
  for (const [name, value] of Object.entries(secrets)) {
    const seen = log.match(new RegExp(`.*(?<![\\w-])${value}(?![\\w-]).*`, 'i'));
    assert.equal(seen, null, `the ${name} is in the log`);
  }
});
