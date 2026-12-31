/**
 * What two people do in a session, each one in their own browser: look, talk,
 * send files, control, record, and say goodbye. The operating system's side of
 * the application is imitated here and tested on its own elsewhere.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import {
  allow,
  customer,
  framedBy,
  launch,
  meet as meetIn,
  openSession,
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

/** Bytes that are easy to compare. */
const sample = (size) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + 7) % 251));

test('files reach the other side whole, in both directions', async () => {
  const s = await meet({ name: 'Ana Prieto' });
  const plan = sample(3_000_123);
  // From the customer: small files are taken without asking.
  await s.client.getByRole('button', { name: /^Archivos/ }).click();
  await s.client.locator('input[type=file]').setInputFiles({
    name: 'plano cocina.pdf',
    mimeType: 'application/pdf',
    buffer: plan,
  });
  await s.panel.getByRole('button', { name: /^Archivos/ }).click();
  const [arrived] = await Promise.all([
    s.panel.waitForEvent('download'),
    s.panel
      .getByRole('list', { name: 'Archivos de la sesión' })
      .getByRole('button', { name: 'Guardar' })
      .click(),
  ]);
  assert.equal(arrived.suggestedFilename(), 'plano cocina.pdf');
  assert.ok(plan.equals(await readFile(await arrived.path())), 'the same bytes');

  // To the customer: they decide, and they are warned about programs.
  await s.panel.locator('input[type=file]').setInputFiles({
    name: 'arreglo.exe',
    mimeType: 'application/octet-stream',
    buffer: sample(50_000),
  });
  await s.client.getByText('puede instalar o ejecutar programas').waitFor();
  const [saved] = await Promise.all([
    s.client.waitForEvent('download'),
    s.client.getByRole('button', { name: 'Recibir' }).click(),
  ]);
  assert.equal(saved.suggestedFilename(), 'arreglo.exe');
  await s.panel.getByText('Entregado').waitFor();

  // A program from the customer is not taken quietly.
  await s.client.locator('input[type=file]').setInputFiles({
    name: 'factura.pdf.exe',
    mimeType: 'application/octet-stream',
    buffer: sample(1_000),
  });
  await s.panel.getByRole('button', { name: 'Recibir' }).waitFor();
  await s.panel.getByRole('button', { name: 'Rechazar' }).click();
  await s.client.getByText('No lo ha aceptado').waitFor();
  await s.close();
});

test('a capture and a recording need permission, and end up in the downloads', async () => {
  const s = await meet({ name: 'Taller Norte' });
  await s.panel.getByRole('button', { name: 'Capturar' }).click();
  const [picture] = await Promise.all([
    s.panel.waitForEvent('download'),
    allow(s.client, 'guarde imágenes de lo que compartes'),
  ]);
  assert.match(picture.suggestedFilename(), new RegExp(`^Lume ${s.code} [\\d-]+ [\\d.]+\\.png$`));
  assert.equal((await readFile(await picture.path())).subarray(1, 4).toString(), 'PNG');

  await s.panel.getByRole('button', { name: 'Grabar' }).click();
  await allow(s.client, 'grabe en vídeo');
  await s.client.getByText('Está grabando en vídeo').waitFor();
  await s.panel.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  // The customer stops it. What was recorded until then is kept.
  const [video] = await Promise.all([
    s.panel.waitForEvent('download'),
    s.client.getByRole('button', { name: 'Parar la grabación' }).click(),
  ]);
  assert.match(video.suggestedFilename(), /\.(mp4|webm)$/);
  const playable = await watchVideo(s.panel, await readFile(await video.path()));
  assert.equal(playable.width, 960);
  assert.ok(playable.length > 1, `all of it: ${JSON.stringify(playable)}`);

  // Saying no leaves everything as it was.
  await s.panel.getByRole('button', { name: 'Grabar' }).click();
  await s.client.getByRole('button', { name: 'No permitir' }).click();
  await s.panel.getByText(/no ha permitido/i).waitFor();
  await s.close();
});

test("the technician works on the customer's computer", async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto' });
  const events = s.actions;
  // Out of habit, twice. The second one does not take the question back.
  await s.panel.getByRole('button', { name: 'Controlar' }).dblclick();
  await allow(s.client, 'use el ratón y el teclado');
  await s.panel.getByRole('button', { name: 'Dejar el control' }).waitFor();
  await s.client.getByText('Puede usar el ratón y el teclado').waitFor();

  // A click lands where the technician sees it, whatever the size of their window.
  await s.panel.mouse.click(...(await placeOf(s.panel, 0.25, 0.25)));
  const down = await until('the click', async () =>
    (await events()).find(({ kind }) => kind === 'down'),
  );
  assert.ok(
    Math.abs(down.x - 0.25) < 0.004 && Math.abs(down.y - 0.25) < 0.004,
    JSON.stringify(down),
  );

  await s.panel.keyboard.type('Cocina señora Muñoz, 3.450 €');
  await until('the text', () =>
    s.client.evaluate(() => window.testMachine.text === 'Cocina señora Muñoz, 3.450 €'),
  );
  await s.panel.mouse.wheel(0, 300);
  await until('the wheel', async () => (await events()).some(({ kind }) => kind === 'wheel'));
  await s.panel.keyboard.press('ControlOrMeta+a');
  await until('a shortcut', async () =>
    (await events()).some(
      ({ kind, key, modifiers }) =>
        kind === 'press' && key === 'a' && modifiers.includes('control'),
    ),
  );
  await s.panel.getByRole('button', { name: 'Teclas' }).click();
  await s.panel.getByRole('menuitem', { name: /Administrador de tareas/ }).click();
  await until("a combination the technician's computer would keep", async () =>
    (await events()).some(({ key, modifiers }) => key === 'Escape' && modifiers?.length === 2),
  );

  // The clipboard asks for its own permission. Nobody but the customer can answer: until they do,
  // what the technician presses goes nowhere, not even with Lume in front on the other computer.
  await s.panel.getByRole('button', { name: 'Portapapeles', exact: true }).click();
  await s.client.getByText('copie y pegue texto').waitFor();
  await s.panel.getByText('El control espera a que Ana Prieto responda.').waitFor();
  const done = async () => (await events()).filter(({ kind }) => kind !== 'up').length;
  const carriedOut = await done();
  await s.panel.locator('video').click();
  await s.panel.keyboard.press('Alt+Tab');
  await s.panel.keyboard.press('Enter');
  await s.panel.waitForTimeout(400);
  assert.equal(await done(), carriedOut);
  await allow(s.client, 'copie y pegue texto');
  await s.panel.getByRole('button', { name: 'Portapapeles compartido' }).waitFor();
  await s.panel.evaluate(() => navigator.clipboard.writeText(' (IVA aparte)'));
  await s.panel.locator('video').click();
  await s.panel.keyboard.press('ControlOrMeta+v');
  await until('the paste', () =>
    s.client.evaluate(() => window.testMachine.text.endsWith('3.450 € (IVA aparte)')),
  );
  const copiedHere = (text) => () =>
    s.panel.evaluate(async (all) => (await navigator.clipboard.readText()) === all, text);
  await s.client.evaluate(() => {
    window.testMachine.selected = 'Referencia 88-120';
  });
  await s.panel.keyboard.press('ControlOrMeta+c');
  await until('the copy', copiedHere('Referencia 88-120'));
  // Nothing was selected this time. What is there is not passed off as new, and can be brought.
  await s.client.evaluate(() => {
    window.testMachine.selected = '';
    window.testMachine.clipboard = 'De ayer';
  });
  await s.panel.keyboard.press('ControlOrMeta+c');
  await s.panel.getByText('No se ha copiado texto nuevo en el equipo de Ana Prieto.').waitFor();
  assert.ok(await copiedHere('Referencia 88-120')());
  await s.panel.getByRole('button', { name: 'Traer lo que hay' }).click();
  await until('what was there', copiedHere('De ayer'));
  // A long text arrives whole, and one that is too long is not cut without a word.
  const long = 'Línea del presupuesto. '.repeat(2_700);
  await s.panel.evaluate((text) => navigator.clipboard.writeText(text), long);
  await s.panel.locator('video').click();
  await s.panel.keyboard.press('ControlOrMeta+v');
  await until('all of it', () =>
    s.client.evaluate((text) => window.testMachine.text.endsWith(text), long),
  );
  await s.client.evaluate(() => {
    window.testMachine.selected = 'x'.repeat(64_001);
  });
  await s.panel.keyboard.press('ControlOrMeta+c');
  await s.panel
    .getByText('Lo copiado es demasiado largo para traerlo.', { exact: false })
    .waitFor();

  // Another monitor, also with permission. Control goes on.
  await s.panel.getByRole('button', { name: 'Monitor' }).click();
  await s.panel.getByRole('menuitemradio', { name: 'Monitor 2' }).click();
  await allow(s.client, 'vea también Monitor 2');
  await s.client.getByText('Monitor 2', { exact: true }).waitFor();
  await until('the new picture', () =>
    s.panel.evaluate(() => document.querySelector('video').videoWidth === 1280),
  );

  // A window opened as administrator refuses. Control stays.
  await s.client.evaluate(() => {
    window.testRefuse = { manual_input: 'Elevated window' };
  });
  await s.panel.locator('video').click();
  await s.panel.getByText(/permisos de administrador/).waitFor();
  await s.client.getByRole('button', { name: 'Reabrir como administrador' }).waitFor();

  // The window of Lume is in front. Only who writes has to know.
  await s.client.evaluate(() => {
    window.testRefuse = { manual_input: 'Lume in front' };
  });
  await s.panel.keyboard.type('hola');
  await s.panel.getByText(/tiene delante la ventana de Lume/).waitFor();
  await s.client.evaluate(() => {
    window.testRefuse = {};
  });
  await s.panel.getByRole('button', { name: 'Dejar el control' }).waitFor();

  // The customer takes it back with one click, and nothing else arrives.
  await s.client.getByRole('button', { name: 'Quitar el control' }).click();
  await s.panel.getByRole('button', { name: 'Controlar' }).waitFor();
  const before = (await events()).length;
  await s.panel.locator('video').click();
  await s.panel.keyboard.type('nada');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal((await events()).length, before);
  await s.close();
});

test('in the small window of the application, whatever arrives is in sight', async () => {
  const s = await meet({ desktop: true, client: { viewport: { width: 364, height: 521 } } });
  const inSight = (what) =>
    until(`${what} in sight`, () =>
      what.evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        const bar = document.querySelector('header').getBoundingClientRect();
        return top >= bar.bottom && bottom <= window.innerHeight;
      }),
    );
  // With this allowed, the chat is further down than what fits.
  await s.panel.getByRole('button', { name: 'Controlar' }).click();
  await allow(s.client, 'use el ratón y el teclado');
  await say(s.panel, s.client, '¿Puedes abrir el presupuesto?');
  await inSight(s.client.getByText('¿Puedes abrir el presupuesto?'));

  // A question does not move from under the pointer, and the message waits for the answer.
  await s.panel.getByRole('button', { name: 'Portapapeles', exact: true }).click();
  const yes = s.client.getByRole('button', { name: 'Permitir', exact: true });
  await inSight(yes);
  const before = await yes.boundingBox();
  await say(s.panel, s.client, 'Ahora te paso el plano.');
  assert.deepEqual(await yes.boundingBox(), before);
  await allow(s.client, 'copie y pegue texto');
  await inSight(s.client.getByText('Ahora te paso el plano.'));
  // Meanwhile, the way to take the control back goes with them.
  const atHand = await s.client
    .getByRole('button', { name: 'Quitar el control' })
    .evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const { scrollWidth, clientWidth } = document.documentElement;
      return (
        window.scrollY > 0 &&
        scrollWidth === clientWidth &&
        element === document.elementFromPoint(x + width / 2, y + height / 2)
      );
    });
  assert.ok(atHand, 'the button to take the control back is in front of them');

  await s.client.evaluate(() => window.scrollTo(0, 0));
  await s.panel.getByRole('button', { name: /^Archivos/ }).click();
  await s.panel.locator('input[type=file]').setInputFiles({
    name: 'plano cocina.pdf',
    mimeType: 'application/pdf',
    buffer: sample(1_000),
  });
  await inSight(s.client.getByRole('button', { name: 'Recibir' }));
  await s.client
    .getByRole('status')
    .getByText('Lucía Vidal quiere enviarte un archivo: plano cocina.pdf')
    .waitFor();
  await s.close();
});

test('a link that arrives while the application opens is not lost', async () => {
  const tech = await technician(browser, stack);
  const { context, page } = await customer(browser, stack, { desktop: true, locale: 'pt-BR' });
  const { session } = await openSession(tech.page, stack);
  // The system hands it over once the page has loaded, and its words can come after that.
  await page.route('**/assets/pt-*.js', async (route) => {
    await page.waitForLoadState('load');
    await wait(300);
    await route.continue();
  });
  await page.addInitScript((detail) => {
    const link = new CustomEvent('lume:open-code', { detail });
    window.addEventListener('load', () => window.dispatchEvent(link));
  }, session.code);
  await page.goto(stack.urls.client);
  await page.getByLabel('Eu pedi esta ajuda').waitFor();
  assert.deepEqual([...tech.page.problems, ...page.problems], []);
  await Promise.all([tech.context.close(), context.close()]);
});

test('a window that has been closed is never replaced by another', async () => {
  const tech = await technician(browser, stack);
  const { context, page } = await customer(browser, stack, { desktop: true });
  const { session } = await openSession(tech.page, stack);
  await page.goto(`${stack.urls.client}/?code=${session.code}`);
  await page.getByLabel('He pedido yo esta ayuda').check();
  const update = page.getByRole('button', { name: 'Actualizar la lista' });
  const enter = page.getByRole('button', { name: 'Entrar y compartir' });
  const chosen = page.locator('input[name=share-source]:checked');
  assert.equal(await chosen.count(), 1, 'the main monitor is offered');

  await page.getByLabel('Presupuesto cocina').check();
  await update.click();
  await page.getByText('Buscando monitores').waitFor({ state: 'detached' });
  assert.ok(await page.getByLabel('Presupuesto cocina').isChecked(), 'updating keeps the choice');

  await page.evaluate(() => {
    window.testMachine.windows = [{ id: 12, title: 'Banco', app: 'Navegador' }];
  });
  await update.click();
  await page.getByText('La ventana «Presupuesto cocina» ya no está. Elige otra cosa.').waitFor();
  assert.equal(await chosen.count(), 0);
  assert.ok(await enter.isDisabled());

  await page.getByLabel('Monitor 2').check();
  await enter.click();
  await page.getByText('está viendo: Monitor 2').waitFor();
  const [begun] = await page.evaluate(() =>
    window.testCalls.filter(({ command }) => /^begin_/.test(command)),
  );
  assert.equal(begun.displayId, 2);
  assert.deepEqual([...tech.page.problems, ...page.problems], []);
  await Promise.all([tech.context.close(), context.close()]);
});

test('the end is for both, with a rating and a record of what was allowed', async () => {
  const s = await meet({ name: 'Carpintería Ríos' });
  await say(s.client, s.panel, 'Gracias por la ayuda');
  await s.panel.getByRole('button', { name: 'Grabar' }).click();
  await s.client.getByRole('button', { name: 'No permitir' }).click();
  await s.panel.getByRole('button', { name: 'Finalizar' }).click();
  await s.panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await s.panel.getByText('Sesión finalizada').waitFor();
  await s.client.getByText('La sesión ha terminado').waitFor();
  await s.client.getByText('Muy bien').click();
  await s.client.getByLabel(/añadir algo/).fill('Rápido y claro.');
  await s.client.getByRole('button', { name: 'Enviar opinión' }).click();
  await s.client.getByText('Tu opinión ya está enviada').waitFor();
  const detail = await until('the record', async () => {
    const found = await s.api(`/sessions/${s.code}`);
    return found.events?.some(({ kind }) => kind === 'RATED') && found;
  });
  assert.equal(detail.session.status, 'ENDED');
  assert.equal(detail.session.rating, 5);
  assert.equal(detail.ratingComment, 'Rápido y claro.');
  const kinds = detail.events.map(({ kind }) => kind);
  for (const kind of [
    'SESSION_CREATED',
    'CUSTOMER_JOINED',
    'SHARE_STARTED',
    'RECORD_DENIED',
    'SHARE_STOPPED',
    'SESSION_ENDED',
  ]) {
    assert.ok(kinds.includes(kind), `${kind} is in the record: ${kinds}`);
  }
  // The code is spent.
  await s.client.goto(`${stack.urls.client}/${s.code}`);
  await s.client.getByText('Esta sesión ya ha terminado').waitFor();
  await s.close();
});

test('the customer can leave, come back and reload without asking for another code', async () => {
  const s = await meet({ name: 'Ana Prieto' });
  await s.client.getByRole('button', { name: 'Salir' }).click();
  await s.client.getByText('Has salido de la sesión').waitFor();
  await s.panel
    .getByText(/ha salido|Esperando/)
    .first()
    .waitFor();
  await s.client.getByRole('button', { name: 'Volver a entrar' }).click();
  await s.client.getByText('Conectado con', { exact: false }).waitFor();
  await say(s.client, s.panel, 'Ya estoy otra vez');
  // A reload in the middle goes straight back in, without sharing anything by itself.
  await s.client.reload();
  await s.client.getByText('Conectado con', { exact: false }).waitFor();
  await s.client.getByText('Ahora mismo no compartes nada').waitFor();
  await s.client.getByRole('log').getByText('Ya estoy otra vez').waitFor();
  await s.client.getByRole('button', { name: 'Compartir pantalla' }).click();
  await pictureMoves(s.panel, 'after sharing again');
  await s.close();
});

test('whoever closes the whole browser is gone at once', async () => {
  const theirs = await launch();
  const s = await meet({ name: 'Ana Prieto', elsewhere: theirs });
  // Stopped like this, its page has no time to say goodbye.
  await theirs.close();
  await s.panel
    .getByText(/ha salido|Esperando/)
    .first()
    .waitFor();
  assert.deepEqual(s.panel.problems, []);
  await s.panel.context().close();
});

test('after turning the computer off and on, the session is one click away', async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto' });
  // The application opens again by itself, without the link that brought them.
  await s.client.goto(`${stack.urls.client}/`);
  await s.panel
    .getByText(/Volviendo a conectar|Esperando|ha salido/)
    .first()
    .waitFor();
  await s.client.getByText('Tienes una sesión abierta.').waitFor();
  await s.client.getByRole('link', { name: `Volver a la sesión ${s.code}` }).click();
  await s.client.getByText('Conectado con', { exact: false }).waitFor();
  await say(s.client, s.panel, 'Ya ha arrancado');

  // Once it is over there is nothing to go back to.
  await s.panel.getByRole('button', { name: 'Finalizar' }).click();
  await s.panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await s.client.getByText('La sesión ha terminado').waitFor();
  await s.client.goto(`${stack.urls.client}/`);
  await s.client.getByLabel('Código de sesión').waitFor();
  assert.equal(await s.client.getByText('Tienes una sesión abierta.').count(), 0);
  await s.close();
});

test('nobody else gets into a session in use', async () => {
  const s = await meet({ name: 'Ana Prieto' });
  const stranger = await customer(browser, stack);
  let [asked, tried] = [0, 0];
  stranger.page.on('request', (request) => {
    asked += Number(request.method() === 'POST' && request.url().endsWith('/join'));
  });
  stranger.page.on('websocket', () => (tried += 1));
  await stranger.page.goto(`${stack.urls.client}/${s.code}`);
  await stranger.page.getByLabel('He pedido yo esta ayuda').check();
  await stranger.page.getByRole('button', { name: 'Entrar sin compartir' }).click();
  const taken = stranger.page.getByText('ya está abierta en otro sitio');
  await taken.waitFor();
  await pictureMoves(s.panel, 'with a stranger at the door');
  // It goes on looking, with the place it was given: the service allows few entries a minute.
  await until('a second look', () => tried >= 3, 15_000);
  assert.equal(asked, 1);
  assert.ok(await taken.isVisible());
  // When the first one leaves, the other gets in by itself.
  await s.client.getByRole('button', { name: 'Salir' }).click();
  await stranger.page.getByText('Conectado con', { exact: false }).waitFor();
  await stranger.context.close();
  await s.close();
});

test('a link to another session never takes the customer out of this one by itself', async () => {
  const s = await meet({ desktop: true, name: 'Ana Prieto' });
  const other = await technician(browser, stack);
  const { session } = await openSession(other.page, stack);
  const open = () =>
    s.client.evaluate(
      (code) => window.dispatchEvent(new CustomEvent('lume:open-code', { detail: code })),
      session.code,
    );
  await open();
  await s.client.getByText(`la ${session.code}`, { exact: false }).waitFor();
  await pictureMoves(s.panel, 'with another link waiting');
  await s.client.getByRole('button', { name: 'Seguir aquí' }).click();
  await pictureMoves(s.panel, 'after staying');

  // When they do want to go, nothing of the first one stays alive.
  await open();
  await s.client.getByRole('button', { name: 'Ir a la otra' }).click();
  await s.client.getByLabel('He pedido yo esta ayuda').waitFor();
  assert.ok(
    await s.client.evaluate(() => window.testCalls.some(({ command }) => command === 'end_share')),
  );
  await s.panel
    .getByText(/ha salido|Esperando/)
    .first()
    .waitFor();
  await other.context.close();
  await s.close();
});

test('the customer gets help without leaving FABBRO, and no other site can frame the page', async () => {
  const [tech, client] = await Promise.all([
    technician(browser, stack),
    customer(browser, stack, { viewport: { width: 1366, height: 768 } }),
  ]);
  const { session } = await openSession(tech.page, stack, 'Desde FABBRO');
  const stranger = await framedBy('https://example.com', client.page, stack, session.code);
  await assert.rejects(stranger.getByText('Recibir ayuda').waitFor({ timeout: 1_500 }));
  // The browser says so aloud. That is what this test wants.
  client.page.problems.length = 0;

  const inside = await framedBy('https://fabbroapp.es', client.page, stack, session.code);
  await inside.getByLabel('He pedido yo esta ayuda').check();
  await inside.getByRole('button', { name: 'Entrar y compartir pantalla' }).click();
  await pictureMoves(tech.page, 'inside another program');
  // The room there is small. What matters has to be in sight without looking for it.
  const inSight = (locator) =>
    locator.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      const header = document.querySelector('.masthead').getBoundingClientRect().bottom;
      return top >= header && bottom <= window.innerHeight;
    });
  assert.ok(await inSight(inside.getByText('Conectado con')));
  // That program does not lend the microphone, so nobody is offered to talk.
  assert.equal(await inside.getByRole('button', { name: 'Hablar' }).count(), 0);
  await inside.getByRole('button', { name: 'Archivos' }).scrollIntoViewIfNeeded();
  await tech.page.getByRole('button', { name: 'Grabar' }).click();
  const yes = inside.getByRole('button', { name: 'Permitir', exact: true });
  await yes.waitFor();
  assert.ok((await inSight(inside.getByText('grabe en vídeo'))) && (await inSight(yes)));
  await yes.click();
  await tech.page.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  assert.deepEqual([...tech.page.problems, ...client.page.problems], []);
  await Promise.all([tech.context.close(), client.context.close()]);
});

test('each person reads the session in their own language', async () => {
  const [tech, client] = await Promise.all([
    technician(browser, stack),
    customer(browser, stack, { locale: 'pt-BR' }),
  ]);
  const { joinUrl } = await openSession(tech.page, stack, 'João Almeida');
  await client.page.goto(joinUrl);
  await client.page.getByRole('heading', { name: 'Receber ajuda' }).waitFor();
  assert.equal(await client.page.locator('html').getAttribute('lang'), 'pt-BR');
  await client.page.getByLabel('Idioma').selectOption('en');
  await client.page.getByRole('heading', { name: 'Get help' }).waitFor();
  await client.page.getByLabel('I asked for this help').check();
  await client.page.getByRole('button', { name: 'Join and share screen' }).click();
  await pictureMoves(tech.page, 'between two languages');
  await tech.page.getByRole('button', { name: 'Capturar' }).click();
  await client.page.getByText('save pictures of what you share?').waitFor();
  await client.page.getByRole('button', { name: 'Allow', exact: true }).click();
  await client.page.getByText('Can save pictures').waitFor();
  await tech.page.getByText('Captura guardada en tus descargas.').waitFor();
  assert.deepEqual([...tech.page.problems, ...client.page.problems], []);
  await Promise.all([tech.context.close(), client.context.close()]);
});

test('the public page has an address for each language, and Spanish is the plain one', async () => {
  // Whoever comes to index it has a browser in English.
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  const front = `${stack.urls.client}/`;
  await page.goto(front);
  await page.getByRole('heading', { name: 'Recibir asistencia' }).waitFor();
  assert.equal(await page.title(), 'Lume · Asistencia remota');
  await page.goto(`${front}?lang=en`);
  await page.getByRole('heading', { name: 'Get support' }).waitFor();
  assert.equal(await page.title(), 'Lume · Remote support');
  // What is chosen by hand is remembered, and the address goes back to the plain one.
  await page.getByLabel('Language').selectOption('pt');
  await page.getByRole('heading', { name: 'Receber assistência' }).waitFor();
  assert.equal(page.url(), front);
  // The legal texts are in the language that counts, and say so.
  await page.getByRole('link', { name: 'Privacidade' }).click();
  await page.getByText('Este texto só existe em espanhol').waitFor();
  assert.equal(await page.locator('main').getAttribute('lang'), 'es');
  await context.close();
});
