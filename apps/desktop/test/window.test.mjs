// Tries the application from outside, once it is installed with the page of ./page inside: opens it, by itself
// and with a link, closes it and stops its page, and reads what that page says of what happened in each case.
//
//   LUME_APPLICATION=/opt/lume/lume node --test apps/desktop/test/window.test.mjs
//
// With LUME_TEST_PICTURES, it leaves there what the application said and what the screen showed when it opened
// and when something failed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, version as systemVersion } from 'node:os';
import { join } from 'node:path';
import { kill, platform } from 'node:process';
import { after, test as declare } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { beside, follow, open, photograph, program, soon, system } from './system.mjs';

const downloads = join(homedir(), 'Downloads');
const settings = beside('../src-tauri/Cargo.toml');
const [, version] = /^version = "(.+)"$/m.exec(readFileSync(settings, 'utf8'));

/** The application, while it is open and it was this who opened it. */
let window;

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
    window = open();
    await heard('FACTS');
  }
  // While somebody was using something else, Windows opens it behind and leaves the rest to the person.
  if (platform === 'win32') await system.press(window);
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
  window = open(link);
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
  await heard('ALLOWED', 90);
  if (platform === 'win32') await system.press(window);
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

  // Clicks on it do nothing. Of what is written, which nobody would see, whoever writes is told.
  const told = 'Error: Lume in front';
  assert.deepEqual(found.control, [...Array(6).fill('allowed'), told, told]);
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

// Near the end, because those programs stay in front.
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

async function addWhatIsMissing() {
  if (window) await close();
  await system.takeAway();
  window = open(['lume://START']);
  const { stdout } = await system.agree(window);
  assert.match(stdout, /WebView2/);
  // It downloads and installs it.
  await heard('START', 240);
  await close();
}
// After the ones that could not open without it. Windows 11 always has it.
const canBeWithout = /Windows Server/.test(systemVersion());
test('adds what Windows needs to show its page', addWhatIsMissing, canBeWithout);
