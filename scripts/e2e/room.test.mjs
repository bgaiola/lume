/**
 * Everything else within reach during a session: working from a phone, looking
 * closer, talking, showing a camera, pausing a recording, writing notes, and
 * leaving with something half done.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';

import {
  allow,
  customer,
  enterSharing,
  hand,
  launch,
  meet as meetIn,
  openSession,
  ownClipboard,
  pictureMoves,
  placeOf,
  say,
  technician,
  until,
  watchVideo,
} from './actors.mjs';
import { startStack } from './stack.mjs';

let stack, browser;
before(
  async () => {
    [stack, browser] = await Promise.all([startStack(), launch()]);
  },
  { timeout: 120_000 },
);
after(async () => {
  await browser?.close();
  await stack?.stop();
});

const meet = (options) => meetIn(browser, stack, options);
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const phoneAgent =
  'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const near = (a, b, slack = 0.02) => Math.abs(a - b) <= slack;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('from a phone, the technician taps, drags, scrolls, writes and looks closer', async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto', tech: phone });
  const { panel } = s;
  const last = async (kind) => (await s.actions()).findLast((event) => event.kind === kind);
  await panel.getByRole('button', { name: 'Controlar' }).tap();
  await allow(s.client, 'use el ratón y el teclado');
  await panel.getByRole('button', { name: 'Dejar el control' }).waitFor();
  const fingers = await hand(panel);

  // A tap is a click.
  await panel.touchscreen.tap(...(await placeOf(panel, 0.3, 0.4)));
  const click = await until('the tap', () => last('click'));
  assert.equal(click.button, 'left');
  assert.ok(near(click.x, 0.3) && near(click.y, 0.4), JSON.stringify(click));

  // Held, it is the other button.
  await fingers.down(await placeOf(panel, 0.6, 0.5));
  await wait(650);
  await fingers.up();
  await until('the long press', async () => (await last('click')).button === 'right');

  // Held and then moved, it drags.
  await fingers.down(await placeOf(panel, 0.2, 0.2));
  await wait(650);
  for (const x of [0.3, 0.4, 0.5]) await fingers.move(await placeOf(panel, x, 0.2));
  await fingers.up();
  const drop = await until('the drop', () => last('up'));
  const lift = await last('down');
  assert.ok(near(lift.x, 0.2) && near(drop.x, 0.5), JSON.stringify([lift, drop]));

  // Two fingers together move the page.
  const [cx, cy] = await placeOf(panel, 0.5, 0.5);
  await fingers.down([cx - 30, cy], [cx + 30, cy]);
  for (const up of [20, 50, 90]) await fingers.move([cx - 30, cy - up], [cx + 30, cy - up]);
  await fingers.up();
  // As far as the fingers went, on a screen five times as big as this one.
  await until('the page goes along', async () => {
    const turns = (await s.actions()).filter(({ kind }) => kind === 'wheel');
    return turns.reduce((all, { dy }) => all + dy, 0) >= 3;
  });

  // Apart, they look closer, and that is only for here.
  const before = (await s.actions()).length;
  const zoom = () =>
    panel.locator('video').evaluate((video) => new DOMMatrix(getComputedStyle(video).transform).a);
  assert.equal(await zoom(), 1);
  await fingers.down([cx - 20, cy], [cx + 20, cy]);
  for (const apart of [40, 70, 100]) await fingers.move([cx - apart, cy], [cx + apart, cy]);
  await fingers.up();
  await until('the picture gets bigger', async () => (await zoom()) > 2);
  assert.equal((await s.actions()).length, before, 'nothing reaches the other computer');
  // And a tap still lands where the finger is.
  await panel.touchscreen.tap(...(await placeOf(panel, 0.5, 0.5)));
  await until('the tap on the bigger picture', async () => {
    const { x, y } = await last('click');
    return near(x, 0.5) && near(y, 0.5);
  });

  // The keyboard of the phone, with its own way of deleting.
  await panel.getByRole('button', { name: 'Teclado', exact: true }).tap();
  await panel.keyboard.insertText('Señal del 40 %');
  const written = (text) => () => s.client.evaluate((all) => window.testMachine.text === all, text);
  await until('the text', written('Señal del 40 %'));
  await panel.keyboard.press('Backspace');
  await until('one letter less', written('Señal del 40 '));

  // On this screen the chat takes turns with the picture.
  await say(s.client, panel, 'Ahora sí');
  await panel.getByRole('button', { name: /^Chat/ }).tap();
  await pictureMoves(panel, 'after the chat');
  await s.close();
});

test('the technician looks at real size, reaches the edges and uses the whole screen', async () => {
  const s = await meet({
    desktop: true,
    name: 'Ana Prieto',
    tech: { viewport: { width: 1000, height: 640 } },
  });
  const { panel } = s;
  const placed = () =>
    panel.locator('video').evaluate((video) => {
      const { a, e, f } = new DOMMatrix(getComputedStyle(video).transform);
      return { zoom: a, x: e, y: f };
    });
  const choose = async (name) => {
    await panel.getByRole('button', { name: 'Vista' }).click();
    await panel.getByRole('menuitemradio', { name }).click();
  };
  await choose('Tamaño real');
  const { zoom, x } = await until('real size', async () => {
    const now = await placed();
    return now.zoom > 1 && now;
  });
  const shown = await panel.locator('video').evaluate((video) => {
    const { width, height } = video.getBoundingClientRect();
    return Math.min(width / video.videoWidth, height / video.videoHeight);
  });
  assert.ok(near(shown, 1), `one pixel is one pixel: ${shown}`);

  // With control, the edge brings in what is beyond it.
  await panel.getByRole('button', { name: 'Controlar' }).click();
  await allow(s.client, 'use el ratón y el teclado');
  await panel.getByRole('button', { name: 'Dejar el control' }).waitFor();
  const stage = await panel.locator('.stage-surface').boundingBox();
  await panel.mouse.move(stage.x + stage.width - 4, stage.y + stage.height / 2);
  await until('the hidden part', async () => (await placed()).x < x - 50);
  assert.equal((await placed()).zoom, zoom);
  await choose('Pantalla entera');
  await until('all of it', async () => (await placed()).zoom === 1);

  await panel.getByRole('button', { name: 'Pantalla completa', exact: true }).click();
  await panel.getByRole('button', { name: 'Salir de pantalla completa' }).waitFor();
  assert.ok(await panel.evaluate(() => document.fullscreenElement !== null));
  // There, a question outside of what fills the screen would stop everything without being seen.
  await panel.getByRole('button', { name: 'Finalizar' }).click();
  const question = panel.getByRole('dialog');
  await question.waitFor();
  assert.ok(await question.evaluate((dialog) => document.fullscreenElement.contains(dialog)));
  await question.getByRole('button', { name: 'Seguir en la sesión' }).click();
  await question.waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'Salir de pantalla completa' }).click();
  await panel.getByRole('button', { name: 'Pantalla completa', exact: true }).waitFor();
  await s.close();
});

test('real size stays real when the window changes, and the menus need no mouse', async () => {
  const s = await meet({
    desktop: true,
    name: 'Ana Prieto',
    tech: { viewport: { width: 1000, height: 640 } },
  });
  const { panel } = s;
  const focused = () => panel.evaluate(() => document.activeElement?.textContent);
  const menu = panel.getByRole('button', { name: 'Vista' });
  await menu.focus();
  await panel.keyboard.press('Enter');
  await until('the first option is ready', async () => (await focused()) === 'Pantalla entera');
  await panel.keyboard.press('ArrowDown');
  assert.equal(await focused(), 'Tamaño real');
  await panel.keyboard.press('Escape');
  await panel.getByRole('menu').waitFor({ state: 'detached' });
  assert.equal(await focused(), 'Vista');
  await panel.keyboard.press('Enter');
  await until('open again', async () => (await focused()) === 'Pantalla entera');
  await panel.keyboard.press('ArrowUp');
  await panel.keyboard.press('Enter');

  const size = () =>
    panel.locator('video').evaluate((video) => {
      const { width, height } = video.getBoundingClientRect();
      return Math.min(width / video.videoWidth, height / video.videoHeight);
    });
  await until('real size', async () => near(await size(), 1));
  await panel.setViewportSize({ width: 1500, height: 900 });
  await until('still real in a bigger window', async () => near(await size(), 1));
  await s.close();
});

test('the side panel is as wide as each person wants, or out of the way, and stays like that', async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto' });
  const { panel } = s;
  const box = (selector) => panel.locator(selector).boundingBox();
  const wide = async () => (await box('.room-panel-body')).width;
  await panel.getByRole('button', { name: 'Controlar' }).click();
  await allow(s.client, 'use el ratón y el teclado');
  await panel.getByRole('button', { name: 'Dejar el control' }).waitFor();
  const [x, y] = await placeOf(panel, 0.4, 0.4);
  await panel.mouse.click(x, y);
  await until('the click', async () => (await s.actions()).length > 0);

  const edge = panel.getByRole('separator', { name: 'Ancho de la barra lateral' });
  const pull = async (by) => {
    const from = await edge.boundingBox();
    const at = [from.x + from.width / 2, from.y + from.height / 2];
    await panel.mouse.move(...at);
    await panel.mouse.down();
    await panel.mouse.move(at[0] + by / 2, at[1] + 40, { steps: 4 });
    await panel.mouse.move(at[0] + by, at[1] + 40, { steps: 4 });
    await panel.mouse.up();
  };
  const usual = await wide();
  await wait(300);
  const before = (await s.actions()).length;
  await pull(-180);
  assert.ok(near(await wide(), usual + 180, 2), `${usual} and then ${await wide()}`);
  // The names of what it shows go with it, and the picture keeps the rest.
  assert.ok(near((await box('.room-tabs')).x, (await edge.boundingBox()).x, 1));
  assert.ok(near((await box('.room-stage')).width, (await edge.boundingBox()).x, 1));
  // It happens here, not on the other computer. And the keyboard is still there.
  await wait(300);
  assert.equal((await s.actions()).length, before);
  await panel.keyboard.press('k');
  await until('the key', async () => (await s.actions()).length > before);

  await pull(-1400);
  assert.ok((await box('.room-stage')).width > 500, 'there is always a picture');
  await pull(1400);
  const least = await wide();
  assert.ok(least > 250 && least < usual, `the least is ${least}`);
  assert.ok(near((await box('.room-tabs')).x, (await edge.boundingBox()).x, 1));
  await edge.dblclick();
  assert.equal(await wide(), usual);
  await edge.press('ArrowLeft');
  const chosen = await wide();
  assert.ok(chosen > usual, 'with the keyboard too');

  // Out of the way, and what is written is still known.
  await panel.getByRole('button', { name: 'Esconder la barra' }).click();
  assert.equal((await box('.room-stage')).width, 1440);
  assert.equal(await edge.count(), 0);
  await s.client.getByRole('button', { name: /^Chat/ }).click();
  await s.client.getByLabel('Mensaje', { exact: true }).fill('¿Sigues ahí?');
  await s.client.getByRole('button', { name: 'Enviar mensaje' }).click();
  await panel.getByText('Ana Prieto: ¿Sigues ahí?').waitFor();
  await panel.reload();
  await panel.getByRole('button', { name: 'Mostrar la barra' }).waitFor();
  assert.equal((await box('.room-stage')).width, 1440);
  await panel.getByRole('button', { name: 'Mostrar la barra' }).click();
  await panel.getByLabel('Mensaje', { exact: true }).waitFor();
  assert.equal(await wide(), chosen);
  assert.deepEqual([...panel.problems, ...s.client.problems], []);
  await s.close();
});

test('the tools say their names wherever they fit, in every language', async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto' });
  const { panel } = s;
  const address = new URL(panel.url());
  const read = () =>
    panel.evaluate(async () => {
      // The row finds out how much room it has when the page is drawn.
      for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame);
      const named = (tool) => tool.querySelector('span').offsetWidth > 1;
      const [tools, tabs] = ['.room-tools', '.room-tabs'].map((one) => document.querySelector(one));
      return {
        names: [...tools.querySelectorAll('.tool')].filter(named).length,
        all: tools.querySelectorAll('.tool').length,
        fits: [tools, tabs].every((one) => one.scrollWidth <= one.clientWidth),
        aligned:
          tabs.getBoundingClientRect().x -
          document.querySelector('.room-edge').getBoundingClientRect().x,
        open: named(tabs.querySelector('[aria-expanded=true]')),
      };
    });
  for (const lang of ['es', 'pt', 'en']) {
    address.searchParams.set('lang', lang);
    await panel.goto(address.href);
    await pictureMoves(panel, `in ${lang}`);
    let names = 0;
    for (const width of [1024, 1280, 1440, 1920]) {
      await panel.setViewportSize({ width, height: 800 });
      const now = await read();
      assert.ok(now.fits, `${lang}, ${width}: something does not fit`);
      assert.ok(now.open, `${lang}, ${width}: what is open has no name`);
      assert.ok(Math.abs(now.aligned) <= 1, `${lang}, ${width}: ${now.aligned} pixels apart`);
      assert.ok(
        now.names >= names,
        `${lang}, ${width}: ${now.names} names, ${names} with less room`,
      );
      names = now.names;
    }
    assert.equal(names, (await read()).all, `${lang}: with all the room, all the names`);
  }
  await s.close();
});

test('what only this page has is not lost without asking', async () => {
  const s = await meet({ name: 'Taller Norte' });
  const { panel } = s;
  await s.client.getByRole('button', { name: /^Archivos/ }).click();
  await s.client.locator('input[type=file]').setInputFiles({
    name: 'medidas.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('largo 2.400'),
  });
  await panel.getByText('Taller Norte te ha enviado medidas.pdf.').waitFor();

  // Not even by closing the window, which asks in the words of the browser.
  const asked = panel.waitForEvent('dialog');
  await panel.close({ runBeforeUnload: true });
  const dialog = await asked;
  assert.equal(dialog.type(), 'beforeunload');
  await dialog.dismiss();

  await panel.getByRole('button', { name: 'Finalizar' }).click();
  await panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await panel.getByText('Sesión finalizada').waitFor();
  await panel.getByLabel('Resuelto', { exact: true }).check();
  await panel.getByLabel('Resumen para el historial').fill('Medidas comprobadas.');
  const away = panel.getByRole('link', { name: 'Ir a las sesiones' });
  await away.click();
  const question = panel.getByRole('dialog');
  await question.getByText('Hay archivos recibidos que no has guardado').waitFor();
  await question.getByText('El resultado y el resumen no están guardados.').waitFor();
  await question.getByRole('button', { name: 'Quedarme' }).click();
  await question.waitFor({ state: 'detached' });
  assert.equal(
    await panel.getByLabel('Resumen para el historial').inputValue(),
    'Medidas comprobadas.',
  );

  // Saving how it went takes them out, but not without the files. Each time they try.
  for (const summary of ['Medidas tomadas.', 'Medidas comprobadas.']) {
    await panel.getByLabel('Resumen para el historial').fill(summary);
    await panel.getByRole('button', { name: 'Guardar y salir' }).click();
    await question.getByText('Hay archivos recibidos que no has guardado').waitFor();
    assert.equal(await question.getByText('El resultado y el resumen').count(), 0);
    assert.equal((await s.api(`/sessions/${s.code}`)).session.summary, summary);
    await question.getByRole('button', { name: 'Quedarme' }).click();
    await question.waitFor({ state: 'detached' });
  }
  await panel.getByLabel('Resumen para el historial').fill('Medidas comprobadas y enviadas.');

  // If it cannot be saved, they stay with it in front of them.
  await panel.route('**/v1/sessions/*', (route) =>
    route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  );
  await away.click();
  const saveAndLeave = question.getByRole('button', { name: 'Guardar y salir' });
  const [file] = await Promise.all([panel.waitForEvent('download'), saveAndLeave.click()]);
  assert.equal(file.suggestedFilename(), 'medidas.pdf');
  await question.getByText('No se ha podido guardar. Vuelve a intentarlo.').waitFor();
  assert.equal(await question.getByText('Hay archivos recibidos').count(), 0);
  await panel.unroute('**/v1/sessions/*');
  await saveAndLeave.click();
  await panel.waitForURL('**/dashboard');
  const { session } = await s.api(`/sessions/${s.code}`);
  assert.equal(session.outcome, 'RESOLVED');
  assert.equal(session.summary, 'Medidas comprobadas y enviadas.');
  await s.close();
});

test('with a full disk, a recording ends with all that there was', async () => {
  const s = await meet({ name: 'Taller Norte' });
  const { panel } = s;
  // The browser hands over the video every few seconds. There is room for the first time.
  await panel.evaluate(() => {
    const real = FileSystemWritableFileStream.prototype.write;
    window.testRoom = 1;
    FileSystemWritableFileStream.prototype.write = function write(...rest) {
      window.testRoom -= 1;
      return window.testRoom < 0
        ? Promise.reject(new DOMException('No room', 'QuotaExceededError'))
        : real.apply(this, rest);
    };
  });
  const record = async () => {
    await panel.getByRole('button', { name: 'Grabar' }).click();
    await allow(s.client, 'grabe en vídeo');
    await panel.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  };
  await record();
  const video = await panel.waitForEvent('download', { timeout: 40_000 });
  await panel.getByText('este equipo no ha podido seguir guardando', { exact: false }).waitFor();
  const cut = await watchVideo(panel, await readFile(await video.path()));
  assert.ok(cut.width === 960 && cut.length > 8, `with both times: ${JSON.stringify(cut)}`);
  await s.client.getByText('Está grabando en vídeo').waitFor({ state: 'detached' });

  // With room again, so is there a way to record.
  await panel.evaluate(() => {
    window.testRoom = Infinity;
  });
  await record();
  await wait(1_500);
  const [again] = await Promise.all([
    panel.waitForEvent('download'),
    panel.getByRole('button', { name: 'Parar la grabación' }).click(),
  ]);
  assert.ok((await watchVideo(panel, await readFile(await again.path()))).length > 1);
  await s.close();
});

test('signing out in another tab leaves the session standing, and says how to end it', async () => {
  const s = await meet({ name: 'Taller Norte' });
  const { panel } = s;
  const email = s.auth.user.email;
  const tab = await panel.context().newPage();
  await tab.goto(stack.urls.panel + '/dashboard');
  await tab.getByRole('button', { name: 'Salir de tu cuenta' }).click();
  await tab.getByLabel('Tu correo').waitFor();

  await say(s.client, panel, 'Sigo aquí');
  await panel.getByRole('button', { name: 'Finalizar' }).click();
  await panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await panel.getByText('Has salido de tu cuenta en este navegador.', { exact: false }).waitFor();

  await tab.getByLabel('Tu correo').fill(email);
  const before = stack.logs.api.length;
  await tab.getByRole('button', { name: 'Enviar código' }).click();
  const { code } = await stack.mail(email, 'callback?token=', before);
  await tab.getByLabel('Código de 6 cifras').fill(code);
  await tab.waitForURL('**/dashboard');
  await panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await panel.getByText('Sesión finalizada').waitFor();
  await s.client.getByText('La sesión ha terminado').waitFor();
  await s.close();
});

test('a code that nobody used ends without asking how it went', async () => {
  const { page, context } = await technician(browser, stack);
  const { session } = await openSession(page, stack, 'Nadie todavía');
  await page.getByRole('button', { name: 'Finalizar' }).click();
  await page.getByRole('button', { name: 'Finalizar sesión' }).click();
  await page
    .getByText(`Nadie ha llegado a usar el código ${session.code}`, { exact: false })
    .waitFor();
  assert.equal(await page.getByText('¿Cómo ha quedado?').count(), 0);
  await page.getByRole('link', { name: 'Ir a las sesiones' }).click();
  await page.waitForURL('**/dashboard');
  assert.deepEqual(page.problems, []);
  await context.close();
});

/** Whether this page is making a sound with the other person's voice. */
const hears = (page) =>
  page.evaluate(async () => {
    const stream = document.querySelector('audio')?.srcObject;
    if (!stream) return false;
    const context = (window.testEar ??= new AudioContext());
    const source = context.createMediaStreamSource(stream);
    const ear = context.createAnalyser();
    source.connect(ear);
    const wave = new Float32Array(ear.fftSize);
    for (let i = 0; i < 40; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      ear.getFloatTimeDomainData(wave);
      if (wave.some((value) => Math.abs(value) > 0.01)) return true;
    }
    return false;
  });

test('they talk to each other, and each one can see whose microphone is open', async () => {
  const s = await meet({ name: 'Taller Norte' });
  await s.panel.getByRole('button', { name: 'Hablar' }).click();
  await s.client.getByText('te está hablando').waitFor();
  await until('the customer hears', () => hears(s.client));
  await s.client.getByRole('button', { name: 'Hablar' }).click();
  await s.panel.getByText('tiene el micrófono abierto').waitFor();
  await until('the technician hears', () => hears(s.panel));

  await s.client.getByRole('button', { name: 'Cerrar el micrófono' }).click();
  await s.panel.getByText('tiene el micrófono abierto').waitFor({ state: 'detached' });
  await s.panel.getByRole('button', { name: 'Silenciar' }).click();
  await s.client.getByText('te está hablando').waitFor({ state: 'detached' });
  assert.equal(await s.client.locator('audio').count(), 0);

  // Whoever comes in later would hear them without knowing it. So it closes when they go.
  await s.panel.getByRole('button', { name: 'Hablar' }).click();
  await s.client.getByText('te está hablando').waitFor();
  await s.client.getByRole('button', { name: 'Salir' }).click();
  await s.panel.getByText('Tu micrófono se ha cerrado porque Taller Norte ha salido.').waitFor();
  await s.client.getByRole('button', { name: 'Volver a entrar' }).click();
  await s.panel.getByRole('button', { name: 'Hablar' }).waitFor();
  assert.equal(await s.client.getByText('te está hablando').count(), 0);
  const kinds = (await s.api(`/sessions/${s.code}`)).events.map(({ kind }) => kind);
  assert.ok(kinds.includes('VOICE_STARTED'), `in the record: ${kinds}`);
  await s.close();
});

test('a phone shows a machine with its camera, and sees where to look', async () => {
  const [tech, client] = await Promise.all([
    technician(browser, stack),
    customer(browser, stack, { ...phone, userAgent: phoneAgent, permissions: ['camera'] }),
  ]);
  const { joinUrl } = await openSession(tech.page, stack, 'Nave dos');
  await client.page.goto(joinUrl);
  assert.equal(
    await client.page.getByRole('button', { name: 'Entrar y compartir pantalla' }).count(),
    0,
  );
  await client.page.getByLabel('He pedido yo esta ayuda').check();
  await client.page.getByRole('button', { name: 'Entrar y enseñar con la cámara' }).tap();
  await pictureMoves(tech.page, 'the camera');

  await tech.page.mouse.move(...(await placeOf(tech.page, 0.7, 0.3)));
  const mark = client.page.locator('.camera-pointer');
  await mark.waitFor();
  await until('the mark is where the technician points', () =>
    mark.evaluate((element) => {
      const { left, top } = element.style;
      return Math.abs(parseFloat(left) - 70) < 3 && Math.abs(parseFloat(top) - 30) < 3;
    }),
  );
  await tech.page.mouse.move(5, 5);
  await mark.waitFor({ state: 'detached' });
  assert.deepEqual([...tech.page.problems, ...client.page.problems], []);
  await Promise.all([tech.context.close(), client.context.close()]);
});

test('a recording waits when paused, and goes on in another file on another monitor', async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto' });
  const { panel } = s;
  await panel.getByRole('button', { name: 'Grabar' }).click();
  await allow(s.client, 'grabe en vídeo');
  await panel.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  const began = Date.now();
  await wait(2_000);
  await panel.getByRole('button', { name: 'Pausar' }).click();
  const clock = () => panel.getByRole('button', { name: 'Parar la grabación' }).innerText();
  const stopped = await clock();
  await wait(2_500);
  assert.equal(await clock(), stopped);
  await panel.getByRole('button', { name: 'Seguir' }).click();
  await until('the clock goes on', async () => (await clock()) !== stopped);

  // No player shows a picture that changes size half way. So each size has its file.
  const files = [];
  panel.on('download', (download) => files.push(download));
  await panel.getByRole('button', { name: 'Monitor' }).click();
  await panel.getByRole('menuitemradio', { name: 'Monitor 2' }).click();
  // With much to do, a browser takes a while to say that the picture on the page has another size.
  await panel.evaluate(() => {
    const later = (event) => {
      if (event.isTrusted) {
        event.stopImmediatePropagation();
        setTimeout(() => event.target.dispatchEvent(new Event('resize')), 500);
      }
    };
    window.addEventListener('resize', later, { capture: true });
  });
  await allow(s.client, 'vea también Monitor 2');
  await until('the first file', () => files.length === 1);
  const recording = (Date.now() - began) / 1000 - 2.5;
  await wait(2_500);
  await panel.getByRole('button', { name: 'Parar la grabación' }).click();
  await until('the second file', () => files.length === 2);
  assert.match(files[1].suggestedFilename(), / \(2\)\.mp4$/);
  const [first, second] = await Promise.all(
    files.map(async (file) => watchVideo(panel, await readFile(await file.path()))),
  );
  assert.deepEqual([first.width, first.height], [1920, 1080]);
  assert.deepEqual([second.width, second.height], [1280, 1024]);
  assert.ok(first.length > 2 && first.length < recording + 0.5, `${first.length} of ${recording}`);
  assert.ok(second.length > 1, `the rest: ${second.length}`);

  // Both are at hand until the session is over.
  await panel.getByRole('button', { name: /^Archivos/ }).click();
  const takes = panel.getByRole('list', { name: 'Capturas y grabaciones' });
  assert.equal(await takes.getByRole('listitem').count(), 2);
  await Promise.all([
    panel.waitForEvent('download'),
    takes.getByRole('button', { name: 'Guardar otra vez' }).first().click(),
  ]);
  await s.close();
});

test('leaving with a recording going on asks first, and does not lose it', async () => {
  const s = await meet({ name: 'Taller Norte' });
  const { panel } = s;
  await panel.getByRole('button', { name: 'Grabar' }).click();
  await allow(s.client, 'grabe en vídeo');
  await panel.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  await wait(1_500);
  const back = panel.getByRole('link', { name: 'Volver a las sesiones' });
  await back.click();
  await panel.getByText('Hay algo a medias').waitFor();
  await panel.getByRole('button', { name: 'Quedarme' }).click();
  await panel.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  await back.click();
  const [video] = await Promise.all([
    panel.waitForEvent('download'),
    panel.getByRole('button', { name: 'Salir igualmente' }).click(),
  ]);
  await panel.waitForURL('**/dashboard');
  const { width, length } = await watchVideo(panel, await readFile(await video.path()));
  assert.ok(width === 960 && length > 1, 'it can be played');
  // The customer keeps the session, and is told that nobody is recording any more.
  await s.client.getByText('Está grabando en vídeo').waitFor({ state: 'detached' });
  await s.close();
});

test('whoever shares from a browser is told how to be helped with the mouse', async () => {
  const s = await meet({ name: 'Ana Prieto' });
  await s.panel.getByRole('button', { name: 'Controlar' }).click();
  await s.panel.getByText('necesita la aplicación de Lume').waitFor();
  await s.panel.getByRole('button', { name: 'Enviarle cómo abrirla' }).click();
  const message = s.client.getByRole('log').getByText('abre esta sesión en la aplicación de Lume');
  await message.waitFor();
  assert.ok((await message.innerText()).includes(s.joinUrl));

  // They stop showing, and the technician asks for it again.
  await s.client.getByRole('button', { name: 'Dejar de compartir' }).click();
  await s.panel.getByText('sin compartir la pantalla').waitFor();
  await until('nothing of it stays here', () =>
    s.panel.locator('video').evaluate((video) => video.srcObject === null),
  );
  await s.panel.getByRole('button', { name: 'Pedir que comparta' }).click();
  await s.client.getByText('te pide que compartas la pantalla').waitFor();
  await s.client.getByRole('button', { name: 'Compartir pantalla' }).click();
  await pictureMoves(s.panel, 'shared again');

  // They change what they show without stopping in between.
  await s.client.getByRole('button', { name: 'Compartir otra cosa' }).click();
  await until('the other picture', () => s.client.evaluate(() => window.testShares === 3));
  await pictureMoves(s.panel, 'something else');
  // And the browser's own button to stop is as good as ours.
  await s.client.evaluate(() => {
    window.testTrack.stop();
    window.testTrack.dispatchEvent(new Event('ended'));
  });
  await s.client.getByText('Ahora mismo no compartes nada').waitFor();
  await s.panel.getByText('sin compartir la pantalla').waitFor();
  await s.close();
});

test('the invitation is copied, and the notes are kept until the summary', async () => {
  const [{ page, context, auth }, client] = await Promise.all([
    technician(browser, stack, ownClipboard(browser)),
    customer(browser, stack),
  ]);
  const { joinUrl, session } = await openSession(page, stack, 'Nuria, compras');
  const copied = async () => {
    const field = await page.evaluateHandle(() => {
      document.body.append(document.createElement('textarea'));
      return document.body.lastElementChild;
    });
    await field.press('ControlOrMeta+v');
    return field.evaluate((element) => {
      element.remove();
      return element.value;
    });
  };
  await page.getByRole('button', { name: 'Copiar enlace' }).click();
  await page.getByText('Enlace copiado.').waitFor();
  assert.equal(await copied(), joinUrl);
  await page.getByRole('button', { name: 'Copiar código' }).click();
  await page.getByText('Código copiado.').waitFor();
  assert.equal(await copied(), session.code);
  for (const name of ['WhatsApp', 'Correo']) {
    const href = await page.getByRole('link', { name }).getAttribute('href');
    assert.ok(decodeURIComponent(href).includes(joinUrl), `${name}: ${href}`);
  }

  await page.getByRole('button', { name: /^Notas/ }).click();
  const notes = page.getByLabel('Notas del técnico');
  await notes.fill(
    'No imprimía desde el jueves. Era el controlador antiguo. Queda instalado el nuevo.',
  );
  await page.getByText('Guardado.').waitFor();

  // Until the ones from before are here, nobody can write over them.
  const detail = `**/v1/sessions/${session.code}`;
  await page.route(detail, (route) => route.abort());
  await page.reload();
  await page.getByRole('button', { name: /^Notas/ }).click();
  await page.getByText('No se han podido traer las notas.').waitFor();
  assert.ok(await notes.isDisabled());
  await page.unroute(detail);
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await until('the notes are back', async () =>
    (await notes.inputValue()).startsWith('No imprimía'),
  );
  await enterSharing(client.page, joinUrl);

  // The last words count, even without waiting for them to be saved.
  await notes.press('Control+End');
  await notes.pressSequentially(' Avisar a compras.');
  await page.getByRole('button', { name: 'Finalizar' }).click();
  await page.getByRole('button', { name: 'Finalizar sesión' }).click();
  await page.getByText('Sesión finalizada').waitFor();
  const summary = page.getByLabel('Resumen para el historial');
  await summary.fill('Impresora de Nuria.');
  await page.getByRole('button', { name: /mis notas/ }).click();
  await until('a draft', async () => (await summary.inputValue()).length > 40);
  assert.ok(
    (await summary.inputValue()).startsWith('Impresora de Nuria.'),
    'under their own words',
  );
  await page.getByLabel('Queda algo pendiente').check();
  await page.getByRole('button', { name: 'Guardar y salir' }).click();
  await page.waitForURL('**/dashboard');
  await page.getByRole('link', { name: /Nuria, compras/ }).click();
  await until('the summary', async () =>
    (await page.getByLabel('Resumen').inputValue()).includes('Avisar a compras'),
  );
  assert.ok(await page.getByLabel('Queda algo pendiente').isChecked());

  // What is being corrected here does not take back what somebody writes meanwhile elsewhere.
  await page.getByLabel('Resumen').fill('Impresora de Nuria, resuelto.');
  await page.evaluate(
    async ([url, token]) => {
      await fetch(url, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ notes: 'Escrito desde otro sitio.' }),
      });
    },
    [`${stack.urls.api}/v1/sessions/${session.id}`, auth.accessToken],
  );
  await page.getByRole('link', { name: 'Sesiones' }).last().click();
  await page.getByText('Hay cambios sin guardar.').waitFor();
  await page.getByRole('button', { name: 'Guardar y salir' }).click();
  await page.waitForURL('**/dashboard*');
  await page.getByRole('link', { name: /Nuria, compras/ }).click();
  await until(
    'both changes',
    async () =>
      (await page.getByLabel('Notas internas').inputValue()) === 'Escrito desde otro sitio.' &&
      (await page.getByLabel('Resumen').inputValue()) === 'Impresora de Nuria, resuelto.',
  );
  assert.deepEqual([...page.problems, ...client.page.problems], []);
  await Promise.all([context.close(), client.context.close()]);
});

test('an address that leads nowhere says so, and a page from an older version renews itself', async () => {
  const { page, context, auth } = await technician(browser, stack);
  await page.goto(stack.urls.panel + '/no-existe');
  await page.getByText('Esta página no existe').waitFor();
  await page.getByRole('link', { name: 'Ir a las sesiones' }).click();
  await page.getByRole('heading', { name: 'Sesiones' }).waitFor();

  // They had it open when a new version was published, and the piece with the room has another name.
  const { session } = await openSession(page, stack);
  const address = `${stack.urls.panel}/session/${session.code}`;
  const read = async (path) => (await fetch(stack.urls.panel + path)).text();
  const html = await read('/');
  const [main] = html.match(/\/assets\/index-[\w-]+\.js/);
  const before = (await read(main)).replaceAll(/room-[\w-]+\.js/g, 'room-before.js');
  await page.route('**/assets/index-before.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: before }),
  );
  let visits = 0;
  await page.route(address, (route) => {
    visits += 1;
    return visits > 1
      ? route.continue()
      : route.fulfill({
          contentType: 'text/html',
          body: html.replace(main, '/assets/index-before.js'),
        });
  });
  await page.goto(address);
  await page.getByText('Esperando al cliente').first().waitFor();
  assert.equal(visits, 2);
  await context.close();

  // If it is not that, it does not go round and round.
  const again = await technician(browser, stack, { session: auth });
  await again.page.route('**/assets/room-*.js', (route) =>
    route.fulfill({ status: 404, body: '' }),
  );
  await again.page.goto(address);
  await again.page.getByText('Esta página ha fallado').waitFor();
  await again.page.getByRole('button', { name: 'Volver a cargar' }).waitFor();
  await again.context.close();
});
