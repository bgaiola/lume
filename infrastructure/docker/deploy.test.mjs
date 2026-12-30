// The deployment, with a repository, a GitHub and a Docker made up for the occasion.
// The images and the containers are one file each, so the test can see what runs.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), 'lume-deploy-'));
const bin = path.join(root, 'bin');
let place, repo, world, state;
let count = 0;

/** What each command of the machine answers. `world` holds the images and what is running. */
const commands = {
  docker: `
echo "$*" >> "$WORLD/said"
image() { cat "$WORLD/image-$1" 2>/dev/null; }
case "$1 $2" in
  "image inspect") [[ -e "$WORLD/image-\${3#*:}" ]] ;;
  "image ls") [[ -e "$WORLD/list" ]] && cat "$WORLD/list"; exit 0 ;;
  "image rm") shift 2; for each in "$@"; do rm -f "$WORLD/image-\${each#*:}"; done ;;
  "build "*)
    for ((i = 1; i <= $#; i++)); do
      [[ "\${!i}" == -t ]] && { j=$((i + 1)); tag=\${!j#*:}; }
      [[ "\${!i}" == LUME_RELEASE=* ]] && release=\${!i#*=}
    done
    [[ -e "\${!#}/not-in-git" ]] && { echo "built from the folder" >&2; exit 1; }
    find "\${!#}" -mindepth 1 ! -perm -o=r > "$WORLD/hidden"
    cat "\${!#}/works" > "$WORLD/works-$release"; echo "$release" > "$WORLD/image-$tag" ;;
  "tag "*) cp "$WORLD/image-\${2#*:}" "$WORLD/image-\${3#*:}" ;;
  "exec "*) [[ -n "\${NO_DATABASE:-}" ]] && exit 1; printf 'the whole database' ;;
  "logs "*) echo 'what the service said' ;;
  "compose "*)
    [[ "$*" == *tunnel* ]] && exit 0
    image production > "$WORLD/running"
    [[ $(cat "$WORLD/works-$(image production)" 2>/dev/null || echo yes) != no ]] ;;
esac`,
  gh: `cat "$WORLD/checks"`,
  curl: `[[ $(cat "$WORLD/works-$(cat "$WORLD/running")" 2>/dev/null) == silent ]] && exit 22
printf '{"status":"ok","release":"%s"}' "$(cat "$WORLD/running")"`,
};

const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
/** A new version, that comes up, does not, or comes up and does not answer. */
function version(works = 'yes', { push = 'main' } = {}) {
  writeFileSync(path.join(repo, 'works'), works);
  git('add', '-A', ':!not-in-git');
  git('commit', '--quiet', '--allow-empty', '-m', `version ${works}`);
  if (push) git('push', '--quiet', 'origin', `HEAD:refs/heads/${push}`);
  return git('rev-parse', 'HEAD');
}
const read = (name) => readFileSync(path.join(world, name), 'utf8').trim();
const copies = () => {
  const folder = path.join(state, 'backup/before');
  return existsSync(folder) ? readdirSync(folder) : [];
};
const run = (...args) => {
  const env = typeof args.at(-1) === 'object' ? args.pop() : {};
  return promisify(execFile)(
    'bash',
    [path.join(repo, 'infrastructure/docker/deploy.sh'), ...args],
    {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: place,
        WORLD: world,
        LUME_STATE: state,
        LUME_PAUSE: '0',
        ...env,
      },
    },
  );
};
const refused = (words) => (error) => {
  assert.equal(error.code, 1);
  assert.match(error.stderr, words);
  return true;
};

before(() => {
  mkdirSync(bin);
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
});
beforeEach(() => {
  place = path.join(root, `place-${++count}`);
  repo = path.join(place, 'repo');
  world = path.join(place, 'world');
  state = path.join(place, 'state');
  for (const folder of [repo, world, path.join(state, 'backup')]) {
    mkdirSync(folder, { recursive: true });
  }
  execFileSync('git', [
    'init',
    '--quiet',
    '--bare',
    '--initial-branch=main',
    `${place}/origin.git`,
  ]);
  git('init', '--quiet', '--initial-branch=main');
  git('remote', 'add', 'origin', `${place}/origin.git`);
  cpSync(here, path.join(repo, 'infrastructure/docker'), { recursive: true });
  writeFileSync(path.join(state, 'backup/run.sh'), 'the copy of before');
  writeFileSync(path.join(world, 'checks'), 'success\tchecks\nskipped\tnightly\n');
  writeFileSync(path.join(world, 'image-production'), 'first');
  writeFileSync(path.join(world, 'running'), 'first');
});
after(() => rmSync(root, { recursive: true, force: true }));

test('a version goes in, with a copy of the database made before', async () => {
  const commit = version();
  writeFileSync(path.join(repo, 'not-in-git'), 'something of this folder');
  const { stdout } = await run();
  assert.equal(read('running'), commit);
  assert.equal(read('image-previous'), 'first');
  assert.equal(stdout.match(new RegExp(commit, 'g')).length, 2, 'both addresses say it');
  const [copy, ...more] = copies();
  assert.deepEqual(more, []);
  assert.equal(readFileSync(path.join(state, 'backup/before', copy), 'utf8'), 'the whole database');
  const said = read('said').split('\n');
  const at = (what) => said.findIndex((line) => line.includes(what));
  assert.ok(at('pg_dump') < at('compose'), 'the copy comes first');
  assert.equal(
    readFileSync(path.join(state, 'backup/run.sh'), 'utf8'),
    readFileSync(path.join(here, 'backup-local.sh'), 'utf8'),
  );
});

test('whoever runs it, who is somebody else, can read all of it', async () => {
  version();
  await run();
  assert.equal(read('hidden'), '');
});

test('one that does not come up, or does not answer, leaves the one that was there', async () => {
  for (const fault of ['no', 'silent']) {
    version(fault);
    await assert.rejects(run(), refused(/Going back[\s\S]+has not been left in production/));
    assert.equal(read('running'), 'first', fault);
    assert.equal(read('image-production'), 'first', fault);
  }
  const good = version();
  await run();
  assert.equal(read('running'), good);
});

test('going back is one word', async () => {
  await assert.rejects(run('--back'), refused(/no earlier version/));
  const second = version();
  await run();
  assert.equal(read('running'), second);
  await run('--back');
  assert.equal(read('running'), 'first');
});

test('what has not been checked does not go in', async () => {
  const nothing = { said: () => (existsSync(path.join(world, 'said')) ? read('said') : '') };
  const checks = (text) => writeFileSync(path.join(world, 'checks'), text);
  version();
  checks('');
  await assert.rejects(run(), refused(/No check has passed/));
  checks('skipped\tchecks\n');
  await assert.rejects(run(), refused(/No check has passed/));
  checks('success\tchecks\nfailure\tbrowser (room)\n');
  await assert.rejects(run(), refused(/failure\tbrowser \(room\)/));
  checks('success\tchecks\nin_progress\tserver\n');
  await assert.rejects(run(), refused(/in_progress\tserver/));
  checks('success\tchecks\n');
  await assert.rejects(run(version('yes', { push: null })), refused(/not on GitHub/));
  await assert.rejects(run('nonsense'), refused(/There is no commit/));
  assert.equal(nothing.said(), '');
  assert.equal(read('running'), 'first');
});

test('without a copy of the database nothing is touched', async () => {
  version();
  await assert.rejects(run({ NO_DATABASE: '1' }));
  assert.equal(read('running'), 'first');
  assert.equal(read('image-production'), 'first');
  assert.deepEqual(
    copies().filter((name) => name.endsWith('.dump')),
    [],
  );
});

test('a release can go in before main, and says so', async () => {
  version();
  git('checkout', '--quiet', '-b', 'release');
  const commit = version('yes', { push: 'release' });
  const { stderr } = await run(commit);
  assert.equal(read('running'), commit);
  assert.match(stderr, /not in main yet/);
});

test('only the last copies and the last images stay', async () => {
  const folder = path.join(state, 'backup/before');
  mkdirSync(folder);
  for (const day of ['01', '02', '03', '04']) {
    writeFileSync(path.join(folder, `2026-12-${day}T000000Z-x.dump`), 'old');
  }
  const tags = ['e', 'd', 'c', 'b', 'a'];
  writeFileSync(
    path.join(world, 'list'),
    [
      '2026-12-09\tlume-server:production',
      '2026-12-08\tlume-server:previous',
      ...tags.map((tag, index) => `2026-12-0${7 - index}\tlume-server:${tag}`),
    ].join('\n'),
  );
  for (const tag of tags) writeFileSync(path.join(world, `image-${tag}`), tag);
  version();
  await run();
  assert.equal(copies().length, 3);
  assert.ok(copies().includes('2026-12-04T000000Z-x.dump'));
  assert.deepEqual(
    tags.filter((tag) => existsSync(path.join(world, `image-${tag}`))),
    ['e', 'd', 'c'],
  );
});

test('two at the same time do not mix', async () => {
  version();
  const answers = await Promise.allSettled([run(), run()]);
  const [lost] = answers.filter(({ status }) => status === 'rejected');
  assert.match(lost.reason.stderr, /Another deployment is running/);
});
