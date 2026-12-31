// Holds a whole session with the application, once it is installed for the servers of this computer: the
// technician in a browser that nobody sees, and the person in front of the real window, with the real mouse and
// the real keyboard.
//
//   LUME_APPLICATION=/opt/lume/lume LUME_TEST_CHROME=/usr/bin/google-chrome \
//     node --test apps/desktop/test/session.test.mjs
//
// The application has to be built with local.conf.json or, on Linux, with LUME_LOCAL_BUILD. What stack.mjs asks
// for has to be there too. With LUME_TEST_PICTURES, it leaves there what each one was looking at.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, platform } from 'node:process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';

import {
  launch,
  openSession,
  ownClipboard,
  pictureMoves,
  placeOf,
  technician,
  until,
  write,
} from '../../../scripts/e2e/actors.mjs';
import { startStack } from '../../../scripts/e2e/stack.mjs';
import {
  beside,
  follow,
  open,
  photograph,
  pictures,
  program,
  run,
  soon,
  system,
} from './system.mjs';

const folder = mkdtempSync(join(tmpdir(), 'lume-session-'));
/** Bytes that are easy to compare. */
const sample = (size) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + 7) % 251));

/** Windows and Linux: what the window says is read through its browser. */
async function throughItsBrowser(window) {
  const app = await until(
    'the application opens',
    () => chromium.connectOverCDP('http://127.0.0.1:9222').catch(() => undefined),
    30_000,
  );
  const page = await until('it has a page', () =>
    app
      .contexts()[0]
      ?.pages()
      .find((one) => one.url() !== 'about:blank'),
  );
  page.setDefaultTimeout(15_000);
  if (platform === 'win32') {
    // There it speaks the language of the computer.
    await page.evaluate(() => localStorage.setItem('lume-language', 'es'));
    await page.reload();
  }
  const problems = [];
  page.on('pageerror', ({ message }) => problems.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  return {
    problems,
    sees: (text) => page.getByText(text).first().waitFor(),
    async press(name) {
      const [button, box, field] = ['button', 'checkbox', 'textbox'].map((role) =>
        page.getByRole(role, { name, exact: true }),
      );
      const what = button.or(box).or(field).first();
      await until(`${name} can be pressed`, () => what.isEnabled());
      await what.scrollIntoViewIfNeeded();
      const { x, y, width, height } = await what.boundingBox();
      // On Linux, the place in the screen.
      const [left, top] =
        platform === 'linux'
          ? await page.evaluate(() => [screenX, screenY + outerHeight - innerHeight])
          : [0, 0];
      const point = [left + x + width / 2, top + y + height / 2];
      await system.press(window, ...point.map(Math.round));
    },
    type: (text) => system.type(text),
    /** In the window with which the system asks for a file. */
    async pick(file) {
      if (platform === 'win32') {
        // Some signs of a path would be keys there.
        return system.type(`${file.replace(/[+^%~(){}[\]]/g, '{$&}')}{ENTER}`);
      }
      // The first letter makes room to write the rest. Enter would cancel: Chromium wants the button.
      await system.type(file[0]);
      await wait(1_000);
      await system.type(file.slice(1));
      await wait(1_000);
      const { stdout } = await run('xdotool', ['getwindowfocus', 'getwindowgeometry', '--shell']);
      const [X, Y, WIDTH, HEIGHT] = ['X', 'Y', 'WIDTH', 'HEIGHT'].map((name) =>
        Number(new RegExp(`^${name}=(.+)$`, 'm').exec(stdout)[1]),
      );
      await system.press(window, X + WIDTH - 50, Y + HEIGHT - 28);
    },
    look: (file) => page.screenshot({ path: file }),
    read: () => page.locator('body').innerText(),
    leave: () => app.close(),
  };
}

/** A Mac only lets others read a window the way a screen reader does. */
function throughItsWindow({ pid }) {
  const helper = spawn('swift', [beside('person.swift'), pid], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const answers = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  const ask = async (order) => {
    helper.stdin.write(`${order}\n`);
    const { value = 'no, it has ended' } = await answers.next();
    if (!value.startsWith('yes')) throw new Error(`${order}: ${value}`);
    return value;
  };
  return {
    problems: [],
    sees: (text) => ask(`sees ${text}`),
    press: (name) => ask(`press ${name}`),
    type: (text) => ask(`type ${text}`),
    put: (...where) => ask(`put ${where.join(' ')}`),
    async pick(file) {
      // The first letter makes room to write the rest. Then, one return to go there and another to open it.
      await ask(`type ${file[0]}`);
      await wait(1_500);
      await ask(`type ${file.slice(1)}`);
      await wait(1_000);
      await ask('enter');
      await wait(1_500);
      await ask('enter');
    },
    look: () => undefined,
    read: () => ask('read'),
    leave: () => helper.kill(),
  };
}

/** Something of the person, open in the editor that their system brings. */
async function openDocument(person) {
  const file = join(folder, 'pedido.txt');
  writeFileSync(file, '\uFEFFCocina de la señora Muñoz\n');
  if (platform === 'win32') {
    // With its whole name: Git brings another one, which is not a program.
    const notepad = '$env:SystemRoot\\System32\\notepad.exe';
    await run('powershell', [`Start-Process ${notepad} '${file}' -WindowStyle Maximized`]);
    await wait(2_000);
    // In Windows 11 the window is not of the program that was opened.
    const its = "(Get-Process | Where-Object MainWindowTitle -Match '^pedido').Id";
    const pid = await until('the editor', async () =>
      (await run('powershell', [its])).stdout.trim(),
    );
    // Windows leaves it behind the one that was being used, until the person looks for it.
    await system.press({ pid });
  } else if (platform === 'darwin') {
    // What is written is what stays, without the corrections of the system.
    const plain = [
      '-NSAutomaticSpellingCorrectionEnabled',
      'NO',
      '-CorrectSpellingAutomatically',
      'NO',
    ];
    await run('open', ['-a', 'TextEdit', file, '--args', ...plain]);
    const { stdout } = await run('pgrep', ['-x', 'TextEdit']);
    await person.put(stdout.trim(), 0, 40, 620, 420);
  } else {
    spawn('mousepad', [file], { detached: true, stdio: 'ignore' }).unref();
    const maximised = ['-r', 'pedido.txt', '-b', 'add,maximized_vert,maximized_horz'];
    await until('the editor', () =>
      run('wmctrl', maximised).then(
        () => true,
        () => false,
      ),
    );
  }
  await wait(2_000);
  return () => readFileSync(file, 'utf8').replace(/^\uFEFF|\r/g, '');
}

const options = {
  skip: !program && 'LUME_APPLICATION does not say where the application is',
  timeout: 400_000,
};
test('somebody is helped with the application, from its link to closing it', options, async (t) => {
  const stack = await startStack({ application: true });
  t.after(() => stack.stop());
  const browser = await launch();
  t.after(() => browser.close());
  const began = Date.now();
  const step = (what) => console.log(`${((Date.now() - began) / 1_000).toFixed(1)} s  ${what}`);
  const { page: tech } = await technician(browser, stack, ownClipboard(browser));
  // On Linux the second one is there from the beginning: see two-monitors.sh.
  let another = platform === 'linux' && { proportion: 1280 / 1024 };
  if (system.plug && env.LUME_TEST_MONITOR) {
    another = await system.plug();
    t.after(() => another.unplug());
  } else if (system.plug) {
    assert.ok(!env.LUME_REQUIRE_DISPLAY, 'nobody plugs another monitor');
    console.log('SKIPPED: going to another monitor, because there is only one');
  }
  const proportion = () =>
    tech.locator('video').evaluate((video) => video.videoWidth / video.videoHeight);
  /** The technician chooses what to look at. */
  const see = async (number) => {
    await tech.getByRole('button', { name: 'Monitor', exact: true }).click();
    await tech.getByRole('menuitemradio', { name: `Monitor ${number}` }).click();
  };
  const seen = (number, expected) =>
    until(
      `monitor ${number} is seen`,
      async () => Math.abs((await proportion()) - expected) < 0.02,
    );
  const picture = async (name) => {
    step(name);
    if (!pictures) return;
    await photograph(name);
    await tech.screenshot({ path: join(pictures, `${name}, technician.png`) });
    await person.look(join(pictures, `${name}, window.png`));
  };

  const { session } = await openSession(tech, stack, 'Ana Prieto');
  const link = `lume://${session.code}`;
  const door = '--remote-debugging-port=9222';
  const window = open({ win32: [link], linux: [door, link] }[platform] ?? [], {
    language: 'es-ES',
    more: { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: door },
  });
  t.after(() => window.stop());
  if (platform === 'win32') await system.press(window);
  const person = platform === 'darwin' ? throughItsWindow(window) : await throughItsBrowser(window);
  t.after(() => person.leave());

  try {
    // A Mac does not hand a link over with the order to open.
    if (platform === 'darwin') await follow(link);
    await enter('1 before entering');
    await pictureMoves(tech, 'the monitor');
    const written = await openDocument(person);
    await picture('2 sharing');
    await until('the screen stays on', () => system.staysOn(window), 30_000);

    // They talk.
    await write(tech, '¿Puedes abrir el pedido, por favor?');
    await person.sees('¿Puedes abrir el pedido, por favor?');
    await person.press('Mensaje');
    await person.type('Ya lo tienes delante');
    await person.press('Enviar mensaje');
    await tech.getByRole('log').getByText('Ya lo tienes delante').waitFor();
    await picture('3 chat');

    // Mouse and keyboard, in a program that has nothing to do with Lume.
    await tech.getByRole('button', { name: 'Controlar' }).click();
    await person.sees('use el ratón y el teclado');
    await picture('4 question');
    await person.press('Permitir');
    await tech.getByRole('button', { name: 'Dejar el control' }).waitFor();
    const onTheDocument = await placeOf(tech, 0.29, 0.39);
    if (platform === 'win32') {
      // The person has just clicked on Lume, and what they had open has the keyboard again.
      await wait(1_000);
      await tech.keyboard.press('Control+End');
    } else {
      // There Lume keeps the keyboard until a click, and who writes is told.
      await tech.keyboard.type('Esto tampoco');
      await tech.getByText('Ana Prieto tiene delante la ventana de Lume.').waitFor();
      await tech.mouse.click(...onTheDocument);
    }
    if (platform === 'darwin') {
      // There, the first one only brings a window to the front.
      await wait(1_000);
      await tech.mouse.click(...onTheDocument);
    }
    await tech.keyboard.type('3.450 € más IVA');
    await tech.keyboard.press('ControlOrMeta+s');
    let first = 'Cocina de la señora Muñoz\n3.450 € más IVA';
    await until('what the technician wrote is in the file', () => written() === first);
    await picture('5 written');

    // Seeing another monitor takes an answer once, and then the technician comes and goes with the program they
    // are working on in front of Lume.
    if (another) {
      const main = await proportion();
      await see(2);
      await person.sees('vea también Monitor 2');
      await person.press('Permitir');
      await seen(2, another.proportion);
      if (platform === 'win32') {
        // The document goes there, where everything is larger. Keys only go to what the technician sees.
        await see(1);
        await seen(1, main);
        await tech.mouse.click(...onTheDocument);
        await tech.keyboard.press('Meta+Shift+ArrowLeft');
        await wait(1_000);
        await see(2);
        await seen(2, another.proportion);
        await tech.mouse.click(...(await placeOf(tech, 0.29, 0.39)));
        await tech.keyboard.press('Control+End');
        await tech.keyboard.type(' en la señal');
        await tech.keyboard.press('Control+s');
        first += ' en la señal';
        await until(
          'what was written in the other monitor is in the file',
          () => written() === first,
        );
        await picture('6 the other monitor');
        await tech.keyboard.press('Meta+Shift+ArrowRight');
        await wait(1_000);
      }
      await see(1);
      await seen(1, main);
      await tech.mouse.click(...onTheDocument);
      await see(2);
      await seen(2, another.proportion);
      await see(1);
      await seen(1, main);
      await picture('6 monitors');
    }

    if (system.ask) {
      // Only the person can see what the system asks, and answer. Afterwards everything goes on.
      await system.ask();
      const covered = tech.getByText('El equipo de Ana Prieto está en una pantalla protegida.');
      await covered.waitFor({ timeout: 60_000 });
      await person.sees('Tu equipo te está preguntando algo en su pantalla protegida.');
      await tech.mouse.click(...onTheDocument);
      await tech.keyboard.type('Esto no llega a ningún sitio');
      step('6 question of the system');
      if (pictures) await tech.screenshot({ path: join(pictures, '6 question, technician.png') });
      await system.refuse();
      await covered.waitFor({ state: 'hidden' });
      await pictureMoves(tech, 'after the question');
    }

    // What is copied on one side is pasted on the other.
    await tech.getByRole('button', { name: 'Portapapeles', exact: true }).click();
    await person.sees('copie y pegue texto');
    await person.press('Permitir');
    await tech.getByRole('button', { name: 'Portapapeles compartido' }).waitFor();
    await tech.evaluate(() => navigator.clipboard.writeText(' (ref. 88-120 ñ)'));
    await tech.mouse.click(...onTheDocument);
    await tech.keyboard.press('ControlOrMeta+v');
    await tech.keyboard.press('ControlOrMeta+s');
    const second = `${first} (ref. 88-120 ñ)`;
    await until('what the technician had copied is in the file', () => written() === second);
    await tech.keyboard.press('ControlOrMeta+a');
    await tech.keyboard.press('ControlOrMeta+c');
    await until('what was in the document can be pasted here', () =>
      tech.evaluate(
        async (all) => (await navigator.clipboard.readText()).replace(/\r/g, '') === all,
        second,
      ),
    );
    await picture('7 clipboard');

    // A file in each direction.
    const plan = sample(3_000_123);
    await tech.getByRole('button', { name: /^Archivos/ }).click();
    await tech.locator('input[type=file]').setInputFiles({
      name: 'plano cocina.pdf',
      mimeType: 'application/pdf',
      buffer: plan,
    });
    await person.press('Recibir');
    await tech.getByText('Entregado').waitFor();
    const saved = readFileSync(join(homedir(), 'Downloads', 'plano cocina.pdf'));
    assert.ok(plan.equals(saved), 'the same bytes');
    await picture('8 file');
    const photo = sample(40_000);
    writeFileSync(join(folder, 'medidas.xlsx'), photo);
    await person.press('Enviar un archivo');
    await wait(3_000);
    await picture('9 choosing a file');
    await person.pick(join(folder, 'medidas.xlsx'));
    // It is of a kind that only holds data, so the technician does not have to accept it.
    const [arrived] = await Promise.all([
      tech.waitForEvent('download'),
      tech
        .getByRole('list', { name: 'Archivos de la sesión' })
        .getByRole('button', { name: 'Guardar' })
        .click(),
    ]);
    assert.equal(arrived.suggestedFilename(), 'medidas.xlsx');
    assert.ok(photo.equals(readFileSync(await arrived.path())), 'the same bytes');

    // The person takes the control back, and the technician says goodbye.
    await person.press('Quitar el control');
    await tech.getByRole('button', { name: 'Controlar' }).waitFor();
    await tech.getByRole('button', { name: 'Finalizar' }).click();
    await tech.getByRole('button', { name: 'Finalizar sesión' }).click();
    await person.sees('La sesión ha terminado');
    await picture('10 the end');
    await until('the screen can turn off', async () => !(await system.staysOn(window)), 30_000);

    // Another day, with Lume still open. This time it is the person who closes it.
    const again = await openSession(tech, stack, 'Ana Prieto');
    await follow(`lume://${again.session.code}`);
    await person.sees(again.session.code);
    await enter('11 another day');
    await pictureMoves(tech, 'the second session');
    if (another?.unplug) {
      // The monitor that is being seen is taken away. Nobody sees another one instead.
      await see(2);
      await person.sees('vea también Monitor 2');
      await person.press('Permitir');
      await seen(2, another.proportion);
      another.unplug();
      await person.sees('Ahora mismo no compartes nada.');
      await picture('12 without the monitor');
      console.log(await tech.locator('body').innerText());
    }
    await system.close(window);
    assert.equal(await soon('the end of the application', window.ended), 0);
    step('closed');
    await tech
      .getByText(/ha salido|Esperando/)
      .first()
      .waitFor();
    assert.deepEqual([...person.problems, ...tech.problems], []);
  } catch (error) {
    await picture('what went wrong').catch(console.error);
    console.log(await person.read().catch(String));
    console.log(person.problems, tech.problems, stack.logs.signaling.slice(-20).join(''));
    throw error;
  }

  async function enter(name) {
    const sure = 'He pedido yo esta ayuda y sé quién me atiende.';
    await person.sees(sure);
    await picture(name);
    await person.press(sure);
    await person.press('Entrar y compartir');
    await person.sees('Conectado con Lucía Vidal');
  }
});
