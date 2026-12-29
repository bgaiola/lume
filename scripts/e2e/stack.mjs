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
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const buildDir = path.join(root, 'node_modules/.cache/lume-e2e');
const run = promisify(execFile);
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
    VITE_API_URL: placeholder.api,
    VITE_SIGNALING_URL: placeholder.signaling,
    VITE_CLIENT_PUBLIC_URL: placeholder.client,
    VITE_CLIENT_API_URL: placeholder.api,
    VITE_CLIENT_SIGNALING_URL: placeholder.signaling,
  };
  const services = ['@lume/signaling...', '@lume/webrtc...'];
  if (!process.env.LUME_E2E_API_DIR) services.push('@lume/api...');
  const filters = services.flatMap((name) => ['--filter', name]);
  await run('pnpm', [...filters, 'run', 'build'], { cwd: root });
  await Promise.all(
    [
      ['apps/web', 'panel'],
      ['apps/client-web', 'client'],
    ].map(([app, out]) =>
      run('pnpm', ['exec', 'vite', 'build', '--outDir', path.join(buildDir, out), '--emptyOutDir'], {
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

/** Headers the static host sends in production, read from the same file it reads. */
function productionHeaders(service) {
  const yaml = readFileSync(path.join(root, 'render.yaml'), 'utf8');
  const block = yaml.split(/^ {2}- type: web$/m).find((part) => part.includes(`name: ${service}\n`));
  const headers = {};
  const pattern = /- path: \/\*\n\s+name: (\S+)\n\s+value: (?:>-\n((?:\s{10,}.+\n?)+)|(.+))/g;
  for (const [, name, folded, plain] of block?.matchAll(pattern) ?? []) {
    headers[name] = (folded ? folded.split('\n').map((s) => s.trim()).filter(Boolean).join(' ') : plain)
      .trim()
      .replace(/^(["'])(.*)\1$/, '$2');
  }
  return headers;
}

async function serveStatic(dir, service, port, replacements) {
  const headers = productionHeaders(service);
  const swap = (text) =>
    replacements.reduce((all, [from, to]) => all.split(from).join(to), text);
  // Production hosts in the policy stand for the local services of this run.
  for (const name of Object.keys(headers)) headers[name] = swap(headers[name]);
  const server = createHttpServer((req, res) => {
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
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/** Forwards TCP to signaling until told to cut the line. */
async function cuttableProxy(port, target) {
  const sockets = new Set();
  let open = true;
  const server = createTcpServer((client) => {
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
  });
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
    const ok = await fetch(url).then((r) => r.ok, () => false);
    if (ok) return;
    await wait(100);
  }
  throw new Error(`No answer from ${url}:\n${log.join('')}`);
}

export async function startStack({ relay = false, env: extraEnv = {} } = {}) {
  if (!process.env.LUME_E2E_REUSE_BUILD) await buildApps();
  const [apiPort, sigPort, sigInner, panelPort, clientPort] = await Promise.all(
    Array.from({ length: 5 }, freePort),
  );
  const urls = {
    api: `http://127.0.0.1:${apiPort}`,
    signaling: `http://127.0.0.1:${sigPort}`,
    panel: `http://127.0.0.1:${panelPort}`,
    client: `http://127.0.0.1:${clientPort}`,
  };
  const database = 'lume_e2e_' + randomBytes(6).toString('hex');
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = '/' + database;
  databaseUrl.searchParams.set('schema', 'public');
  const cleanups = [];
  let relayName = null;
  const turn = {};
  if (relay) {
    const port = await freePort();
    relayName = 'lume-e2e-turn-' + randomBytes(4).toString('hex');
    execFileSync('docker', [
      'run', '-d', '--rm', '--name', relayName, '--label', 'owner=lume-e2e', '--memory', '128m',
      '-p', `127.0.0.1:${port}:3478/udp`, 'coturn/coturn:4.6.3-alpine',
      '-n', '--log-file=stdout', '--lt-cred-mech', '--user=lume:lume-e2e-relay', '--realm=lume.test',
      '--min-port=49160', '--max-port=49240', '--no-tls', '--no-dtls', '--no-cli',
    ]);
    cleanups.push(() => execFileSync('docker', ['rm', '-f', relayName], { stdio: 'ignore' }));
    turn.TURN_URL = `turn:127.0.0.1:${port}`;
    turn.TURN_USERNAME = 'lume';
    turn.TURN_PASSWORD = 'lume-e2e-relay';
  }
  const shared = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'development',
    LOG_LEVEL: 'info',
    DATABASE_URL: databaseUrl.href,
    JWT_SECRET: randomBytes(48).toString('hex'),
    MAGIC_LINK_SECRET: randomBytes(48).toString('hex'),
    SIGNALING_WEBHOOK_SECRET: randomBytes(32).toString('hex'),
    API_PORT: String(apiPort),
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
  await run('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: apiDir, env: shared });
  cleanups.push(async () => {
    const dropping = run('pnpm', ['exec', 'prisma', 'db', 'execute', '--url', adminUrl, '--stdin'], {
      cwd: apiDir,
    });
    dropping.child.stdin.end(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await dropping;
  });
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
  const proxy = await cuttableProxy(sigPort, sigInner);
  cleanups.push(() => proxy.close());
  const replacements = [
    [placeholder.api, urls.api],
    [placeholder.signaling, urls.signaling],
    [placeholder.client, urls.client],
    ['https://api.lumeapp.es', urls.api],
    ['https://signaling.lumeapp.es', urls.signaling],
    ['wss://signaling.lumeapp.es', urls.signaling.replace('http', 'ws')],
  ];
  const servers = await Promise.all([
    serveStatic(path.join(buildDir, 'panel'), 'lume-panel', panelPort, replacements),
    serveStatic(path.join(buildDir, 'client'), 'lume-app', clientPort, replacements),
  ]);
  cleanups.push(() => servers.forEach((server) => server.close()));
  await Promise.all([
    waitForHealth(urls.api + '/health', api, logs.api),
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
        .map((line) => JSON.parse(line.slice(line.indexOf('{'))))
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
    /** Runs statements in the database of this stack. */
    async sql(statements) {
      const running = run(
        'pnpm',
        ['exec', 'prisma', 'db', 'execute', '--url', databaseUrl.href, '--stdin'],
        { cwd: apiDir },
      );
      running.child.stdin.end(statements);
      await running;
    },
    mail,
    /** Sign in through the API, using the message the API would have e-mailed. */
    async signIn(email = `tecnico-${randomBytes(4).toString('hex')}@example.invalid`) {
      const post = (route, body) =>
        fetch(urls.api + '/v1' + route, {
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
    async stop() {
      for (const clean of cleanups.reverse()) {
        try {
          await clean();
        } catch {
          // Keep going: a failed cleanup must not hide the result of the test.
        }
      }
    },
  };
}
