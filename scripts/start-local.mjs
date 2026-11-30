import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error('Run pnpm local from the Lume folder.');
function run(program, args, env = process.env) {
  const result = spawnSync(program, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const workspace = (...args) => run(process.execPath, [pnpm, ...args]);
run(process.execPath, ['scripts/generate-env.mjs']);
const local = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
const db = new URL(local.DATABASE_URL);
const safe =
  ['postgresql:', 'postgres:'].includes(db.protocol) &&
  ['localhost', '127.0.0.1', '[::1]'].includes(db.hostname) &&
  (db.port || '5432') === (local.POSTGRES_PORT || '5432') &&
  decodeURIComponent(db.pathname.slice(1)) === local.POSTGRES_DB;
if (!safe || local.NODE_ENV === 'production') {
  throw new Error('Local setup needs a local .env pointing to its Docker database.');
}
if (process.env.DATABASE_URL && process.env.DATABASE_URL !== local.DATABASE_URL) {
  throw new Error('The shell database differs from the local .env. Clear DATABASE_URL and retry.');
}
run('docker', ['compose', 'version']);
workspace('install', '--frozen-lockfile');
run(
  'docker',
  [
    'compose',
    '--env-file',
    '.env',
    '-f',
    'infrastructure/docker/docker-compose.yml',
    'up',
    '-d',
    '--wait',
    'postgres',
  ],
  { ...process.env, ...local },
);
workspace('--filter', '@lume/api', 'run', 'db:generate');
workspace('--filter', '@lume/api', 'run', 'db:migrate:deploy');
console.log('Panel: http://localhost:5173\nCustomer: http://localhost:5174');
workspace('dev');
