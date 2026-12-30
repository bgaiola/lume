/**
 * A complete, disposable Lume: API, signaling, panel, customer app and relay,
 * each on a free port, with its own database.
 *
 * Every piece is the production build. The browsers in the tests go through a
 * TCP proxy to reach signaling and through a relay to reach each other, so a
 * test can cut either path the way a factory network does and then restore it.
 *
 * Needs a local PostgreSQL (LUME_E2E_DATABASE_ADMIN_URL). Tests that cut the
 * media path also need Docker, for the relay.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer as createTlsServer } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { siteHeaders } from '../site/headers.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const buildDir = path.join(root, 'node_modules/.cache/lume-e2e');
const run = promisify(execFile);
const windows = process.platform === 'win32';
/** On Windows it is not a program, but something that only its command line understands. */
const pnpm = (args, options) => run('pnpm', args, { ...options, shell: windows });
/** Another copy of the API can stand in for this one, to test two branches together. */
const apiDir = process.env.LUME_E2E_API_DIR ?? path.join(root, 'apps/api');

// Built once with these names. The static server swaps in the real ports.
const placeholder = {
  api: 'http://api.lume-e2e.invalid',
  signaling: 'http://signaling.lume-e2e.invalid',
  client: 'http://client.lume-e2e.invalid',
};
const adminUrl =
  process.env.LUME_E2E_DATABASE_ADMIN_URL ?? 'postgresql://lume:lume@127.0.0.1:55433/postgres';
if (!['127.0.0.1', 'localhost', 'postgres'].includes(new URL(adminUrl).hostname)) {
  throw new Error('The end-to-end tests only run against a local, disposable database.');
}

export async function buildApps() {
  const env = {
    ...process.env,
    // As the host builds them, so their pages carry the policy of production too.
    RENDER: 'true',
    RENDER_GIT_COMMIT: 'e2e',
    VITE_API_URL: placeholder.api,
    VITE_CLIENT_PUBLIC_URL: placeholder.client,
    VITE_CLIENT_API_URL: placeholder.api,
  };
  const services = ['@lume/signaling...', '@lume/webrtc...'];
  if (!process.env.LUME_E2E_API_DIR) services.push('@lume/api...');
  const filters = services.flatMap((name) => ['--filter', name]);
  await pnpm([...filters, 'run', 'build'], { cwd: root });
  await Promise.all(
    [
      ['apps/web', 'panel'],
      ['apps/client-web', 'client'],
    ].map(([app, out]) =>
      pnpm(['exec', 'vite', 'build', '--outDir', path.join(buildDir, out), '--emptyOutDir'], {
        cwd: path.join(root, app),
        env,
      }),
    ),
  );
}

async function freePort() {
  const server = createTcpServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

/** A certificate that nobody vouches for. The browsers of a test are told to take it. */
async function ownCertificate() {
  const dir = await mkdtemp(path.join(tmpdir(), 'lume-e2e-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(dir, name));
  await run('openssl', [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
    ...['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
    ...['-keyout', key, '-out', cert],
  ]);
  const pair = { key: await readFile(key), cert: await readFile(cert) };
  await rm(dir, { recursive: true });
  return pair;
}

async function serveStatic(dir, service, port, replacements, certificate) {
  const headers = siteHeaders(service);
  const swap = (text) => replacements.reduce((all, [from, to]) => all.split(from).join(to), text);
  // Production hosts in the policy stand for the local services of this run.
  for (const name of Object.keys(headers)) headers[name] = swap(headers[name]);
  const answer = (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.join(dir, path.normalize(pathname));
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) {
      file = path.join(dir, 'index.html');
    }
    const ext = path.extname(file);
    const text = ['.html', '.js'].includes(ext);
    const body = text ? swap(readFileSync(file, 'utf8')) : readFileSync(file);
    res.writeHead(200, { ...headers, 'content-type': types[ext] ?? 'application/octet-stream' });
    res.end(body);
  };
  const server = certificate ? createHttpsServer(certificate, answer) : createHttpServer(answer);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/** Forwards TCP to a service until told to cut the line. */
async function cuttableProxy(port, target, certificate) {
  const sockets = new Set();
  let open = true;
  const forward = (client) => {
    if (!open) {
      client.destroy();
      return;
    }
    const upstream = connect(target, '127.0.0.1');
    for (const [a, b] of [
      [client, upstream],
      [upstream, client],
    ]) {
      sockets.add(a);
      a.on('error', () => undefined);
      a.on('close', () => {
        sockets.delete(a);
        b.destroy();
      });
      a.pipe(b);
    }
  };
  const server = certificate ? createTlsServer(certificate, forward) : createTcpServer(forward);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    cut() {
      open = false;
      for (const socket of sockets) socket.destroy();
    },
    restore() {
      open = true;
    },
    close() {
      open = false;
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

async function waitForHealth(url, child, log) {
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`Service stopped at start:\n${log.join('')}`);
    const ok = await fetch(url).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    await wait(100);
  }
  throw new Error(`No answer from ${url}:\n${log.join('')}`);
}

/**
 * `secure`: every address is HTTPS, as in production. Safari does less without it.
 * `application`: where the application built for the servers of this computer looks for them.
 */
export async function startStack(options = {}) {
  const cleanups = [];
  const stop = async () => {
    for (const clean of cleanups.splice(0).reverse()) {
      try {
        await clean();
      } catch {
        // Keep going: a failed cleanup must not hide the result of the test.
      }
    }
  };
  try {
    return { ...(await startServers(options, cleanups)), stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function startServers(
  { relay = false, secure = false, application = false, env: extraEnv = {} },
  cleanups,
) {
  if (!process.env.LUME_E2E_REUSE_BUILD) await buildApps();
  const certificate = secure ? await ownCertificate() : undefined;
  const free = await Promise.all(Array.from({ length: 6 }, freePort));
  const [apiInner, sigInner, panelPort, clientPort] = free;
  const [apiPort, sigPort] = application ? [3000, 3001] : free.slice(4);
  const host = application ? 'localhost' : '127.0.0.1';
  const at = (port) => `${secure ? 'https' : 'http'}://${host}:${port}`;
  const urls = {
    api: at(apiPort),
    signaling: at(sigPort),
    panel: at(panelPort),
    client: at(clientPort),
  };
  const apiInside = `http://127.0.0.1:${apiInner}`;
  const database = 'lume_e2e_' + randomBytes(6).toString('hex');
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = '/' + database;
  databaseUrl.searchParams.set('schema', 'public');
  let relayName = null;
  const turn = {};
  if (relay) {
    const port = await freePort();
    relayName = 'lume-e2e-turn-' + randomBytes(4).toString('hex');
    execFileSync('docker', [
      'run',
      '-d',
      '--rm',
      '--name',
      relayName,
      '--label',
      'owner=lume-e2e',
      '--memory',
      '128m',
      '-p',
      `127.0.0.1:${port}:3478/udp`,
      'coturn/coturn:4.6.3-alpine',
      '-n',
      '--log-file=stdout',
      '--lt-cred-mech',
      '--user=lume:lume-e2e-relay',
      '--realm=lume.test',
      '--min-port=49160',
      '--max-port=49240',
      '--no-tls',
      '--no-dtls',
      '--no-cli',
    ]);
    cleanups.push(() => execFileSync('docker', ['rm', '-f', relayName], { stdio: 'ignore' }));
    turn.TURN_URL = `turn:127.0.0.1:${port}`;
    turn.TURN_USERNAME = 'lume';
    turn.TURN_PASSWORD = 'lume-e2e-relay';
  }
  const shared = {
    // Hardly anything starts there without knowing where the system is.
    ...(windows && process.env),
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'development',
    LOG_LEVEL: 'info',
    DATABASE_URL: databaseUrl.href,
    JWT_SECRET: randomBytes(48).toString('hex'),
    MAGIC_LINK_SECRET: randomBytes(48).toString('hex'),
    SIGNALING_WEBHOOK_SECRET: randomBytes(32).toString('hex'),
    API_PORT: String(apiInner),
    SIGNALING_PORT: String(sigInner),
    LUME_PUBLIC_URL: urls.panel,
    LUME_CLIENT_PUBLIC_URL: urls.client,
    LUME_API_PUBLIC_URL: urls.api,
    LUME_SIGNALING_PUBLIC_URL: urls.signaling,
    SIGNALING_INTERNAL_URL: `http://127.0.0.1:${sigInner}`,
    API_CORS_ORIGINS: `${urls.panel},${urls.client}`,
    SIGNALING_CORS_ORIGINS: `${urls.panel},${urls.client}`,
    // Ordinary limits are far below what one test machine needs in a minute.
    RATE_LIMIT_FACTOR: '100',
    ...turn,
    ...extraEnv,
  };
  const sql = async (url, statements) => {
    const args = ['exec', 'prisma', 'db', 'execute', '--url', url, '--stdin'];
    const running = pnpm(args, { cwd: apiDir });
    running.child.stdin.end(statements);
    await running;
  };
  await pnpm(['exec', 'prisma', 'migrate', 'deploy'], { cwd: apiDir, env: shared });
  cleanups.push(() => sql(adminUrl, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
  const logs = { api: [], signaling: [] };
  function start(name, script) {
    const child = spawn(process.execPath, [script], { cwd: path.dirname(script), env: shared });
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.on('data', (data) => logs[name].push(String(data)));
    }
    return child;
  }
  const signalingScript = path.join(root, 'services/signaling/dist/main.js');
  const api = start('api', path.join(apiDir, 'dist/main.js'));
  let signaling = start('signaling', signalingScript);
  cleanups.push(() => api.kill('SIGKILL'));
  cleanups.push(() => signaling.kill('SIGKILL'));
  const proxy = await cuttableProxy(sigPort, sigInner, certificate);
  cleanups.push(() => proxy.close());
  const apiProxy = await cuttableProxy(apiPort, apiInner, certificate);
  cleanups.push(() => apiProxy.close());
  const replacements = [
    [placeholder.api, urls.api],
    [placeholder.signaling, urls.signaling],
    [placeholder.client, urls.client],
    ['https://api.lumeapp.es', urls.api],
    ['https://signaling.lumeapp.es', urls.signaling],
    ['wss://signaling.lumeapp.es', urls.signaling.replace('http', 'ws')],
  ];
  const site = (dir, service, port) =>
    serveStatic(path.join(buildDir, dir), service, port, replacements, certificate);
  const servers = await Promise.all([
    site('panel', 'lume-panel', panelPort),
    site('client', 'lume-app', clientPort),
  ]);
  cleanups.push(() => servers.forEach((server) => server.close()));
  await Promise.all([
    waitForHealth(`${apiInside}/health`, api, logs.api),
    waitForHealth(`http://127.0.0.1:${sigInner}/health`, signaling, logs.signaling),
  ]);

  /** The newest message to somebody whose link has this in it. The log is their mailbox. */
  async function mail(to, about, since = 0) {
    for (let i = 0; i < 100; i++) {
      const found = logs.api
        .slice(since)
        .join('')
        // Written for a person at a terminal, with colours.
        .replace(/\u001b\[\d+m/g, '')
        .split('\n')
        .filter((line) => line.includes(to) && line.includes(about))
        .map((line) => ({ ...JSON.parse(line.slice(line.indexOf('{'))), line }))
        .at(-1);
      if (found) return found;
      await wait(50);
    }
    throw new Error(`No message for ${to} in the API log.`);
  }

  return {
    urls,
    logs,
    databaseUrl: databaseUrl.href,
    env: shared,
    cutSignaling: () => proxy.cut(),
    restoreSignaling: () => proxy.restore(),
    async restartSignaling() {
      signaling.kill('SIGKILL');
      await once(signaling, 'exit');
      signaling = start('signaling', signalingScript);
      await waitForHealth(`http://127.0.0.1:${sigInner}/health`, signaling, logs.signaling);
    },
    cutMedia: () => execFileSync('docker', ['pause', relayName], { stdio: 'ignore' }),
    restoreMedia: () => execFileSync('docker', ['unpause', relayName], { stdio: 'ignore' }),
    relay,
    secure,
    /** Runs statements in the database of this stack. */
    sql: (statements) => sql(databaseUrl.href, statements),
    mail,
    /** Sign in through the API, using the message the API would have e-mailed. */
    async signIn(email = `tecnico-${randomBytes(4).toString('hex')}@example.invalid`) {
      const post = (route, body) =>
        fetch(apiInside + '/v1' + route, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const before = logs.api.length;
      const sent = await post('/auth/magic-link', { email });
      if (!sent.ok) throw new Error(`Login request: ${sent.status} ${await sent.text()}`);
      const { url } = await mail(email, 'callback?token=', before);
      const token = new URL(url).searchParams.get('token');
      const session = await post('/auth/magic-link/callback', { token });
      if (!session.ok) throw new Error(`Login: ${session.status} ${await session.text()}`);
      return session.json();
    },
  };
}
