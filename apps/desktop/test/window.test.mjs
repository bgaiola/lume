// Tries the application from outside, once it is installed with the page of ./page inside: opens it, sends it
// links, closes it and stops its page, and reads what that page says of what happened in each case.
//
//   LUME_APPLICATION=/opt/lume/lume node --test apps/desktop/test/window.test.mjs
//
// With LUME_TEST_PICTURES, it leaves there what the screen showed when something failed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { env, platform } from 'node:process';
import { after, test as declare } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const program = env.LUME_APPLICATION;
const downloads = join(homedir(), 'Downloads');
const settings = new URL('../src-tauri/Cargo.toml', import.meta.url);
const [, version] = /^version = "(.+)"$/m.exec(readFileSync(settings, 'utf8'));

/** The three systems name the same things in their own way. */
const system = {
  win32: {
    name: 'windows',
    close: ({ pid }) => run('taskkill', ['/PID', pid]),
    photograph: (file) =>
      run('powershell', [
        '-Command',
        `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
        $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $picture = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
        [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $screen.Size)
        $picture.Save('${file}')`,
      ]),
    stopPage: () =>
      run('powershell', [
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
          Where-Object CommandLine -Match 'type=renderer.*app\\.lume\\.desktop|app\\.lume\\.desktop.*type=renderer' |
          ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`,
      ]),
    origin: (file) => readFileSync(`${file}:Zone.Identifier`, 'utf8'),
  },
  darwin: {
    name: 'macos',
    close: ({ pid }) => run('swift', [new URL('./close.swift', import.meta.url).pathname, pid]),
    photograph: (file) => run('screencapture', ['-x', file]),
    stopPage: () => run('pkill', ['-KILL', '-f', 'com.apple.WebKit.WebContent']),
    origin: async (file) => (await run('xattr', ['-p', 'com.apple.quarantine', file])).stdout,
  },
  linux: {
    name: 'linux',
    close: () => run('wmctrl', ['-x', '-c', 'lume.lume']),
    photograph: (file) => run('import', ['-window', 'root', file]),
    stopPage: () => run('pkill', ['-KILL', '-f', `^${program} --type=renderer`]),
  },
}[platform];

let window;
/** Opens the application. A Mac hands the link over apart. */
async function open(link) {
  const child = spawn(program, link && platform !== 'darwin' ? [link] : [], { stdio: 'inherit' });
  window = { pid: String(child.pid), ended: once(child, 'exit').then(([code]) => code) };
  if (link && platform === 'darwin') await run('open', [link]);
}
/** Opens a link while the application is open, which is the one that has to receive it. */
const follow = (link) => (platform === 'darwin' ? run('open', [link]) : run(program, [link]));

/** What the page leaves when it has finished. */
async function heard(code, seconds = 60) {
  const file = join(downloads, `lume-${code}.json`);
  for (let left = seconds * 10; !existsSync(file); left -= 1) {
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

after(async () => {
  if (window) await system.close(window).catch(() => undefined);
});

const pictures = env.LUME_TEST_PICTURES;
function test(name, body, only = true) {
  const skip = !program ? 'LUME_APPLICATION does not say where the application is' : !only;
  declare(name, { skip }, async () => {
    try {
      await body();
    } catch (error) {
      if (pictures) {
        mkdirSync(pictures, { recursive: true });
        await system.photograph(join(pictures, `${name}.png`)).catch(console.error);
      }
      throw error;
    }
  });
}

test('opens on the session of a link', async () => {
  await open('lume://FACTS');
  const facts = await heard('FACTS');
  assert.equal(facts.how, 'start');
  assert.ok(facts.address.endsWith('/index.html?code=FACTS'), facts.address);
  assert.ok(facts.secure);
  assert.equal(facts.device.platform, system.name);
  assert.equal(facts.device.version, version);
});

test('does what the page of the customer needs, and nothing else', async () => {
  await follow('lume://CHECK');
  const found = await heard('CHECK', 90);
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
  assert.ok(Math.abs(small.width - 380) < 24 && Math.abs(small.height - 560) < 48);
  assert.ok(found.screen.width - small.x - small.width < 40, 'it is not in the corner');
  assert.deepEqual(back, before);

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

test('when its page stops, it starts again and is not sharing', async () => {
  await follow('lume://SHARE');
  await heard('SHARE');
  await system.stopPage();
  assert.equal((await heard('FACTS')).how, 'start');
});

test('closing the window ends everything', async () => {
  await follow('lume://SHARE');
  await heard('SHARE');
  await close();
});

async function openAgain() {
  await open();
  await heard('FACTS');
  await follow('lume://RUNAS');
  assert.equal(await soon('the end of the first one', window.ended), 0);
  const { device } = await heard('AFTER');
  assert.ok(device.elevated);
  window = { pid: String(await running()) };
  await system.close(window);
  await soon('the end of the second one', gone());
  window = undefined;
}
test('opens again as administrator', openAgain, platform === 'win32');

async function running() {
  const { stdout } = await run('tasklist', ['/FI', 'IMAGENAME eq lume-desktop.exe', '/FO', 'CSV']);
  return /^"lume-desktop\.exe","(\d+)"/m.exec(stdout)?.[1];
}
async function gone() {
  while (await running()) await wait(100);
}
