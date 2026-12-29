// The daily copy, with a vault, a key and a database made up for the occasion.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'backup-local.sh');
const root = mkdtempSync(path.join(tmpdir(), 'lume-backup-'));
const keys = path.join(root, 'keys');
const config = path.join(root, 'config');
const bin = path.join(root, 'bin');
let vault;
let count = 0;

const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
const dayAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const inVault = () => git('-C', vault, 'ls-tree', '-r', '--name-only', 'main').split('\n');
const commits = () => Number(git('-C', vault, 'rev-list', '--count', '--all'));

/** @param {Record<string, string>} env */
const run = (env = {}) =>
  promisify(execFile)('bash', [script], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      LUME_BACKUP_CONFIG: config,
      LUME_BACKUP_REMOTE: vault,
      ...env,
    },
  });

/** Puts copies of those days in a vault with a commit for each, as it used to be. */
function fill(days) {
  const work = path.join(root, `work-${count}`);
  git('clone', '--quiet', vault, work);
  git('-C', work, 'checkout', '--quiet', '-B', 'main');
  mkdirSync(path.join(work, 'daily'));
  mkdirSync(path.join(work, 'historical'));
  writeFileSync(path.join(work, 'historical', 'first.dump.gpg'), 'from before');
  for (const day of days) {
    writeFileSync(path.join(work, 'daily', `${day}.dump.gpg`), `copy of ${day}`);
    git('-C', work, 'add', '-A');
    git('-C', work, 'commit', '--quiet', '-m', day);
  }
  git('-C', work, 'push', '--quiet', 'origin', 'main');
}

before(() => {
  for (const folder of [keys, config, bin]) {
    mkdirSync(folder, { mode: 0o700 });
  }
  const gpg = (...args) =>
    execFileSync('gpg', ['--homedir', keys, '--batch', '--quiet', ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  gpg(
    '--passphrase',
    '',
    '--quick-generate-key',
    'backup@lume.invalid',
    'rsa2048',
    'encr',
    'never',
  );
  writeFileSync(path.join(config, 'recipient.asc'), gpg('--armor', '--export'));
  // Docker, for the two containers this asks. `db` answers only when it is told to.
  writeFileSync(
    path.join(bin, 'docker'),
    '#!/usr/bin/env bash\n' +
      '[[ "$*" == *pg_dump* ]] && { [[ -n "${BROKEN:-}" ]] && { printf half; exit 1; }; printf "the whole database"; exit 0; }\n' +
      'exit 1\n',
  );
  chmodSync(path.join(bin, 'docker'), 0o755);
});
beforeEach(() => {
  vault = path.join(root, `vault-${++count}.git`);
  git('init', '--quiet', '--bare', '--initial-branch=main', vault);
});
after(() => {
  execFileSync('gpgconf', ['--homedir', keys, '--kill', 'all']);
  rmSync(root, { recursive: true, force: true });
});

test('keeps 35 days, and what goes away is not left in the history', async () => {
  fill(Array.from({ length: 50 }, (_, index) => dayAgo(50 - index)));
  await run();
  const daily = inVault().filter((name) => name.startsWith('daily/'));
  assert.equal(daily.length, 35);
  assert.equal(daily[0], `daily/${dayAgo(34)}.dump.gpg`);
  assert.equal(daily.at(-1), `daily/${dayAgo(0)}.dump.gpg`);
  assert.ok(inVault().includes('historical/first.dump.gpg'), 'touches nothing but the daily ones');
  assert.equal(commits(), 1);
});

test('the copy opens with the key, and only with the key', async () => {
  fill([dayAgo(1)]);
  await run();
  const sealed = path.join(root, 'today.gpg');
  writeFileSync(
    sealed,
    execFileSync('git', ['-C', vault, 'show', `main:daily/${dayAgo(0)}.dump.gpg`]),
  );
  assert.ok(!readFileSync(sealed).includes('database'));
  const opened = execFileSync(
    'gpg',
    ['--homedir', keys, '--batch', '--quiet', '--decrypt', sealed],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  assert.equal(opened, 'the whole database');
});

test('after months without copies, the last good ones stay', async () => {
  fill(Array.from({ length: 10 }, (_, index) => dayAgo(200 - index)));
  await run();
  const daily = inVault().filter((name) => name.startsWith('daily/'));
  assert.equal(daily.length, 7);
  assert.equal(daily[0], `daily/${dayAgo(196)}.dump.gpg`);
});

test('a dump that breaks halfway changes nothing', async () => {
  fill([dayAgo(40), dayAgo(1)]);
  const before = git('-C', vault, 'rev-parse', 'main');
  await assert.rejects(run({ BROKEN: '1' }));
  assert.equal(git('-C', vault, 'rev-parse', 'main'), before);
});

test('one copy a day, and the first one in an empty vault', async () => {
  await run();
  assert.deepEqual(inVault(), [`daily/${dayAgo(0)}.dump.gpg`]);
  const first = git('-C', vault, 'rev-parse', 'main');
  await run();
  assert.equal(git('-C', vault, 'rev-parse', 'main'), first);
});

test('the copies made before a deployment do not outlive the daily ones', async () => {
  await run();
  const before = path.join(config, 'before');
  mkdirSync(before);
  for (const [name, days] of Object.entries({
    'old.dump': 35.1,
    'half.dump.part': 90,
    'new.dump': 34,
  })) {
    writeFileSync(path.join(before, name), 'the whole database');
    const at = new Date(Date.now() - days * 86_400_000);
    utimesSync(path.join(before, name), at, at);
  }
  // Also when the copy of the day is made already.
  await run();
  assert.deepEqual(readdirSync(before), ['new.dump']);
});

test('the days are the ones the privacy page promises', () => {
  const days = /^keep_days=(\d+)$/m.exec(readFileSync(script, 'utf8'))?.[1];
  const page = readFileSync(
    path.join(here, '../../apps/client-web/src/legal/privacidad.ts'),
    'utf8',
  );
  assert.match(page, new RegExp(`copia cifrada cada día, que se guarda ${days} días`));
});
