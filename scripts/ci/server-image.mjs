// The server exactly as production runs it: the same image and the same compose
// file, with a database, a network and secrets made up for the occasion.
//
//   node --test scripts/ci/server-image.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const name = `lume-image-${randomBytes(4).toString('hex')}`;
const image = `lume-server:${name}`;
const config = mkdtempSync(path.join(tmpdir(), `${name}-`));
const secret = () => randomBytes(32).toString('hex');
const env = {
  ...process.env,
  LUME_SERVER_IMAGE: image,
  LUME_NETWORK: name,
  LUME_CONFIG: config,
  LUME_TUNNEL_IMAGE: 'not-used',
  LUME_CONFIG_UID: '1000',
  LUME_CONFIG_GID: '1000',
};
const docker = async (...args) =>
  (await promisify(execFile)('docker', args, { cwd: root, env, maxBuffer: 2 ** 25 })).stdout.trim();
const compose = (...args) =>
  docker('compose', '-p', name, '-f', 'infrastructure/docker/production.yml', ...args);
/** Runs inside one of the services, where Node is all there is. */
const inside = (service, code) => compose('exec', '-T', service, 'node', '-e', code);
const ask = async (service, url, options) =>
  JSON.parse(
    await inside(
      service,
      `fetch(${JSON.stringify(url)}, ${JSON.stringify(options ?? {})})
        .then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.text() })))`,
    ),
  );

before(async () => {
  const shared = { JWT_SECRET: secret(), SIGNALING_WEBHOOK_SECRET: secret() };
  const file = (service, values) =>
    writeFileSync(
      path.join(config, `${service}.env`),
      Object.entries({ NODE_ENV: 'production', ...shared, ...values })
        .map((pair) => pair.join('='))
        .join('\n'),
      { mode: 0o600 },
    );
  file('api', {
    MAGIC_LINK_SECRET: secret(),
    TURN_PASSWORD: secret(),
    DATABASE_URL: 'postgresql://lume:lume@db:5432/lume',
    LUME_PUBLIC_URL: 'https://app.lumeapp.es',
    LUME_CLIENT_PUBLIC_URL: 'https://lumeapp.es',
    LUME_API_PUBLIC_URL: 'https://api.lumeapp.es',
    LUME_SIGNALING_PUBLIC_URL: 'wss://signaling.lumeapp.es',
    API_CORS_ORIGINS: 'https://app.lumeapp.es,https://lumeapp.es',
  });
  file('signaling', {
    LUME_API_PUBLIC_URL: 'http://api:3000',
    SIGNALING_CORS_ORIGINS: 'https://app.lumeapp.es,https://lumeapp.es',
  });
  await docker('network', 'create', name);
  await Promise.all([
    docker(
      ...['build', '--quiet', '-t', image, '--build-arg', 'LUME_RELEASE=from-the-test'],
      ...['-f', 'infrastructure/docker/server.Dockerfile', '.'],
    ),
    docker(
      ...['run', '-d', '--name', `${name}-db`, '--network', name, '--network-alias', 'db'],
      ...['-e', 'POSTGRES_USER=lume', '-e', 'POSTGRES_PASSWORD=lume', 'postgres:16-alpine'],
    ),
  ]);
  await compose('up', '-d', '--wait', '--wait-timeout', '90', 'api', 'signaling');
});

after(() => {
  const quietly = (...args) => {
    try {
      execFileSync('docker', args, { cwd: root, env, stdio: 'ignore' });
    } catch {
      // It was not there.
    }
  };
  quietly('compose', '-p', name, '-f', 'infrastructure/docker/production.yml', 'down', '-t', '3');
  quietly('rm', '-f', '-v', `${name}-db`);
  quietly('network', 'rm', name);
  quietly('image', 'rm', image);
  rmSync(config, { recursive: true, force: true });
});

test('both services start from nothing and say which version they are', async () => {
  const [api, signaling] = await Promise.all([
    ask('api', 'http://localhost:3000/health'),
    ask('signaling', 'http://localhost:3001/health'),
  ]);
  for (const { status, body } of [api, signaling]) {
    assert.equal(status, 200, body);
    assert.equal(JSON.parse(body).release, 'from-the-test');
  }
});

test('each one reaches the other, and asks for the shared secret', async () => {
  const { status } = await ask('signaling', 'http://api:3000/health');
  assert.equal(status, 200);
  const end = await ask('api', 'http://signaling:3001/internal/sessions/none/end', {
    method: 'POST',
  });
  assert.ok([401, 403].includes(end.status), `answered ${end.status}`);
});

test('the history is closed to whoever has no account', async () => {
  const { status } = await ask('api', 'http://localhost:3000/v1/sessions');
  assert.equal(status, 401);
});

test('nothing runs as root, writes to its disk or fills it with logs', async () => {
  for (const service of ['api', 'signaling']) {
    const id = await compose('ps', '-q', service);
    const [{ HostConfig: host, Config: own }] = JSON.parse(await docker('inspect', id));
    assert.equal(own.User, '10001:10001');
    assert.equal(host.ReadonlyRootfs, true);
    assert.deepEqual(host.CapDrop, ['ALL']);
    assert.equal(host.LogConfig.Config['max-size'], '10m');
    assert.equal(host.RestartPolicy.Name, 'unless-stopped');
  }
});

test('they stop when they are told to, without being killed', async () => {
  await compose('stop', '-t', '10', 'api', 'signaling');
  for (const service of ['api', 'signaling']) {
    const id = await compose('ps', '-aq', service);
    const code = await docker('inspect', '--format', '{{.State.ExitCode}}', id);
    assert.ok(['0', '143'].includes(code), `${service} left with ${code}`);
  }
});
