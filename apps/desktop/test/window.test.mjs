// Tries the application from outside, once it is installed with the page of ./page inside: opens it, by itself
// and with a link, closes it and stops its page, and reads what that page says of what happened in each case.
//
//   LUME_APPLICATION=/opt/lume/lume node --test apps/desktop/test/window.test.mjs
//
// With LUME_TEST_PICTURES, it leaves there what the application said and what the screen showed when it opened
// and when something failed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, kill, platform } from 'node:process';
import { after, test as declare } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const beside = (file) => fileURLToPath(new URL(file, import.meta.url));
const script = (file, ...options) =>
  run('powershell', ['-ExecutionPolicy', 'Bypass', '-File', beside(file), ...options]);
const program = env.LUME_APPLICATION;
const downloads = join(homedir(), 'Downloads');
const settings = beside('../src-tauri/Cargo.toml');
const [, version] = /^version = "(.+)"$/m.exec(readFileSync(settings, 'utf8'));
const pictures = env.LUME_TEST_PICTURES;
if (pictures) mkdirSync(pictures, { recursive: true });
/** On Linux, the programs that open files and pages. */
const others = join(tmpdir(), 'lume-programs');

/** The three systems name the same things in their own way. */
const system = {
  win32: {
    name: 'windows',
    language: async () => (await run('powershell', ['(Get-UICulture).Name'])).stdout.trim(),
    visit: (link) => run('powershell', ['Start-Process', link]),
    // With a link, Windows opens it by its short name: LUME-D~1.EXE.
    find: () => run('powershell', ["(Get-Process | Where-Object Name -Match '^lume-d').Id"]),
    press: ({ pid }) => script('press.ps1', pid),
    close: ({ pid }) => run('taskkill', ['/PID', pid]),
    photograph: (file) => script('photograph.ps1', file),
    stopPage: () =>
      run('powershell', [
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
          Where-Object CommandLine -Match 'type=renderer.*app\\.lume\\.desktop|app\\.lume\\.desktop.*type=renderer' |
          ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`,
      ]),
    origin: (file) => readFileSync(`${file}:Zone.Identifier`, 'utf8'),
    opened: [/Downloads/, /Edge/],
  },
  darwin: {
    name: 'macos',
    // In Portuguese, whatever language the rest of the computer is in.
    options: ['-AppleLanguages', '(pt-BR)'],
    language: () => 'pt-BR',
    visit: (link) => follow(link),
    find: () => run('pgrep', ['-x', 'lume-desktop']),
    place: ({ pid }) => run('swift', [beside('place.swift'), pid]),
    close: ({ pid }) => run('swift', [beside('close.swift'), pid]),
    photograph: (file) => run('screencapture', ['-x', file]),
    stopPage: () => run('pkill', ['-KILL', '-f', 'com.apple.WebKit.WebContent']),
    origin: async (file) => (await run('xattr', ['-p', 'com.apple.quarantine', file])).stdout,
    opened: [/^Downloads .*Finder/, /Safari/],
  },
  linux: {
    name: 'linux',
    env: {
      LANGUAGE: '',
      LC_ALL: '',
      LANG: 'pt_BR.UTF-8',
      XDG_DATA_HOME: others,
      BROWSER: join(others, 'opens'),
    },
    language: () => 'pt-BR',
    // It does not end until the application does.
    visit: async (link) => spawn('xdg-open', [link], { detached: true, stdio: 'ignore' }).unref(),
    find: () => run('pgrep', ['-o', '-f', `^${program}`]),
    close: () => run('wmctrl', ['-x', '-c', 'lume.lume']),
    photograph: (file) => run('import', ['-window', 'root', file]),
    stopPage: () => run('pkill', ['-KILL', '-f', `^${program} --type=renderer`]),
    opened: [/^.*\/Downloads /, /^https:\/\/lumeapp\.es\/ayuda /],
  },
}[platform];

if (platform === 'linux') {
  // One that shows in its title what it was asked to open, whatever this computer has.
  const opens = join(others, 'opens');
  const list = join(others, 'applications');
  mkdirSync(list, { recursive: true });
  const title = '$(realpath -e "$1" || echo "$1")';
  writeFileSync(opens, `#!/bin/sh\nexec xterm -T "${title}" -e cat\n`, { mode: 0o755 });
  writeFileSync(
    join(list, 'opens.desktop'),
    `[Desktop Entry]\nType=Application\nName=Opens\nExec=${opens} %u\n`,
  );
  writeFileSync(
    join(list, 'mimeapps.list'),
    '[Default Applications]\ninode/directory=opens.desktop\nx-scheme-handler/https=opens.desktop\n',
  );
}

let window;
async function open(...link) {
  const options = [...(system.options ?? []), ...link];
  // Not with ours: whatever it opens would have it too, and this would never finish.
  const said = pictures ? openSync(join(pictures, 'output.txt'), 'a') : 'ignore';
  const stdio = ['ignore', said, said];
  const child = spawn(program, options, { stdio, env: { ...env, ...system.env } });
  const ended = once(child, 'exit').then(([code]) => code);
  window = { pid: String(child.pid), ended, stop: () => child.kill('SIGKILL') };
}
/** Opens a link while the application is open, which is the one that has to receive it. */
async function follow(link) {
  if (platform !== 'darwin') return run(program, [link]);
  // A Mac takes a moment to know what is open, when it was not the one who opened it.
  for (let left = 20; ; left -= 1) {
    try {
      return await run('open', [link]);
    } catch (error) {
      if (left === 0) throw error;
      await wait(500);
    }
  }
}

/** What the page leaves when it has finished. */
const reports = (code) => join(downloads, `lume-${code}.json`);
async function heard(code, seconds = 60) {
  const file = reports(code);
  // Its name is kept for it, empty, a moment before.
  const arrived = () => existsSync(file) && statSync(file).size > 0;
  for (let left = seconds * 10; !arrived(); left -= 1) {
    assert.ok(left > 0, `The page never said anything of ${code}`);
    await wait(100);
  }
  const report = JSON.parse(readFileSync(file, 'utf8'));
  rmSync(file);
  console.log(code, JSON.stringify(report, null, 1));
  assert.equal(report.failed, undefined);
  assert.deepEqual(report.problems, []);
  return report;
}
const soon = (what, promise, seconds = 15) =>
  Promise.race([
    promise,
    wait(seconds * 1_000, undefined, { ref: false }).then(() => {
      throw new Error(`Never happened: ${what}`);
    }),
  ]);
async function close() {
  await system.close(window);
  assert.equal(await soon('the end of the application', window.ended), 0);
  window = undefined;
}

/** The number of the application that is open, when it was not this that opened it. */
async function running() {
  // Not finding it can be an error.
  const { stdout } = await system.find().catch(() => ({ stdout: '' }));
  return /\d+/.exec(stdout)?.[0];
}
async function closeThatOne() {
  await system.close({ pid: await running() });
  for (let left = 60; await running(); left -= 1) {
    assert.ok(left > 0, 'it is still open');
    await wait(100);
  }
}

/** In front, and with its page started. */
async function ready() {
  if (!window) {
    await open();
    await heard('FACTS');
  }
  // While somebody was using something else, Windows opens it behind and leaves the rest to the person.
  await system.press?.(window);
}
/** Leaves nothing open and nothing said, whatever happened. */
async function giveUp() {
  window?.stop();
  window = undefined;
  const pid = await running();
  if (pid) kill(Number(pid), 'SIGKILL');
  for (const file of readdirSync(downloads)) {
    if (/^lume-.*\.json$/.test(file)) rmSync(join(downloads, file));
  }
}
// This would wait for it.
after(() => window?.stop());

const photograph = async (name) => {
  if (pictures) await system.photograph(join(pictures, `${name}.png`)).catch(console.error);
};
function test(name, body, only = true) {
  const skip = !program ? 'LUME_APPLICATION does not say where the application is' : !only;
  declare(name, { skip }, async () => {
    try {
      await body();
    } catch (error) {
      await photograph(name);
      await giveUp();
      throw error;
    }
  });
}

test('opens on the session of a link, in the language of the person', async () => {
  // A Mac does not hand a link over with the order to open.
  const link = platform === 'darwin' ? [] : ['lume://FACTS'];
  await open(...link);
  const facts = await heard('FACTS');
  await photograph('it has just opened');
  assert.equal(facts.how, 'start');
  assert.equal(new URL(facts.address).search, link.length > 0 ? '?code=FACTS' : '');
  assert.ok(facts.secure);
  assert.equal(facts.languages[0], await system.language());
  assert.equal(facts.device.platform, system.name);
  assert.equal(facts.device.version, version);
});

test('does what the page of the customer needs, and nothing else', async () => {
  await ready();
  await follow('lume://CHECK');
  const found = await heard('CHECK', 150);
  assert.equal(found.how, 'link');

  const [display] = found.displays;
  assert.ok(display.title.startsWith('Monitor 1'), display.title);
  const scale = Math.min(1, 1920 / display.width, 1200 / display.height);
  const size = [display.width * scale, display.height * scale].map(Math.round);
  assert.deepEqual(found.received.size, size);
  assert.ok(found.received.colours > 1, 'the picture is all of one colour');
  // Only Linux has no way to leave a window out of the picture.
  if (platform === 'linux') assert.ok(found.received.own > 0.1);
  else assert.ok(found.received.own < 0.001, `${found.received.own} of the picture is this window`);

  const [before, small, back] = found.sizes;
  const bottom = (before.y ?? 0) + before.height;
  assert.ok(bottom <= found.screen.bottom, 'the bar of the system covers a part of it');
  assert.ok(Math.abs(small.width - 380) < 24 && Math.abs(small.height - 560) < 48);
  if (small.x)
    assert.ok(found.screen.width - small.x - small.width < 40, 'it is not in the corner');
  assert.deepEqual(back, before);
  if (found.aside) {
    const [first, second] = found.aside;
    assert.ok(Math.abs(first.x - second.x) > 600, 'it stays in the monitor that is shown');
  }

  assert.deepEqual(new Set(found.control), new Set(['allowed']));
  assert.deepEqual(found.heard, []);
  assert.match(found.revoked, /Permission ended/);
  assert.ok(found.copied);
  assert.match(found.long, /Text too long/);
  assert.match(found.closed, /Permission ended/);

  const name = readdirSync(downloads).find((file) => /^Prueba.*\.bin$/.test(file));
  const file = join(downloads, name);
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), found.file);
  if (system.origin) assert.notEqual(await system.origin(file), '');
  rmSync(file);

  const { code, otherWindow, microphone, ...refused } = found.refused;
  assert.equal(code, 'EvalError');
  assert.equal(otherWindow, 'nothing');
  for (const [what, answer] of Object.entries(refused)) {
    assert.ok(!['allowed', 'no answer'].includes(answer), `${what}: ${answer}`);
  }
});

test('when its page stops, another one starts from the beginning', async () => {
  await ready();
  await follow('lume://DESKS');
  const { size, screen } = await heard('DESKS');
  if (system.place) {
    const { stdout } = await system.place(window);
    const [x, y, width, height] = stdout.split(' ').map(Number);
    const right = screen.width - x - width;
    const stays = right >= 0 && right < 40 && y >= 0 && y + height <= screen.bottom;
    assert.ok(stays, `the small window is not in its corner any more, but in ${stdout}`);
  }
  await system.stopPage();
  const next = await heard('FACTS');
  assert.equal(next.how, 'start');
  assert.deepEqual(next.size, size);
});

test('closing the window ends everything', async () => {
  await ready();
  await follow('lume://SHARE');
  await heard('SHARE');
  await close();
});

test('a link opens it when it was closed', async () => {
  await system.visit('lume://START');
  await heard('START');
  // On a Mac the link can arrive when the page has already started without it.
  rmSync(reports('FACTS'), { force: true });
  await closeThatOne();
});

async function openAgain() {
  await ready();
  await follow('lume://RUNAS');
  assert.equal(await soon('the end of the first one', window.ended), 0);
  window = undefined;
  const { device } = await heard('AFTER');
  assert.ok(device.elevated);
  await closeThatOne();
}
test('opens again as administrator', openAgain, platform === 'win32');

// The last one, because those programs stay in front.
test('files and pages open in the programs of the person', async () => {
  await ready();
  await follow('lume://HANDS');
  const { opened } = await heard('HANDS');
  const windows = opened.map(({ title, app }) => `${title} (${app})`);
  for (const expected of system.opened) {
    assert.ok(
      windows.some((name) => expected.test(name)),
      `${expected} in ${windows.join(', ')}`,
    );
  }
});
