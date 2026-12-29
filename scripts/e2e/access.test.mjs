import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { customer, launch, meet, openSession, pictureMoves, say, technician } from './actors.mjs';
import { startStack } from './stack.mjs';

// Every main screen as somebody who does not see well, or does not use a mouse, meets it.

let stack;
let browser;
let axe;

before(async () => {
  axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  [stack, browser] = await Promise.all([startStack(), launch()]);
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

const rules = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'wcag2aaa', 'best-practice'];

/** Collects what is wrong in each screen, to say it all at once. */
function inspector() {
  const found = [];
  return {
    async look(page, screen) {
      await page.evaluate(axe);
      const violations = await page.evaluate(
        async (values) =>
          (
            await window.axe.run(document, {
              runOnly: { type: 'tag', values },
              resultTypes: ['violations'],
            })
          ).violations.map(({ id, nodes }) => ({
            id,
            where: nodes.map(({ html, any }) => {
              const colours = any[0]?.data;
              const contrast = colours?.contrastRatio
                ? ` ${colours.fgColor} on ${colours.bgColor} = ${colours.contrastRatio}`
                : '';
              return `${html.replace(/\s+/g, ' ').slice(0, 120)}${contrast}`;
            }),
          })),
        rules,
      );
      found.push(...violations.map((violation) => ({ screen, ...violation })));
    },
    done: () => assert.deepEqual(found, []),
  };
}

test('the public page, the legal texts and the entrance read well', async () => {
  const { look, done } = inspector();
  const { page, context } = await customer(browser, stack);
  await page.goto(`${stack.urls.client}/`);
  await page.getByRole('heading', { name: 'Recibir asistencia' }).waitFor();
  await look(page, 'front');
  await page.goto(`${stack.urls.client}/privacidad`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await look(page, 'legal text');
  await page.goto(`${stack.urls.client}/ABC23`);
  await page.getByRole('link', { name: 'Escribir otro código' }).waitFor();
  await look(page, 'code that opens nothing');
  await context.close();

  const visitor = await browser.newContext({ locale: 'es-ES' });
  const login = await visitor.newPage();
  await login.goto(`${stack.urls.panel}/login`);
  await login.getByLabel('Tu correo').fill('no es un correo');
  await login.keyboard.press('Enter');
  await login.getByRole('alert').waitFor();
  await look(login, 'sign-in with a mistake');
  await visitor.close();
  done();
});

test('the panel reads well', async () => {
  const { look, done } = inspector();
  const { page, context } = await technician(browser, stack);
  const { session } = await openSession(page, stack, 'Nuria, compras');
  await look(page, 'invitation');
  for (const [screen, path, heading] of [
    ['sessions', '/dashboard', 'Sesiones'],
    ['team', '/equipo', 'Tu equipo'],
    ['settings', '/ajustes', 'Ajustes'],
    ['new session', '/session/new', 'Nueva sesión'],
    ['missing page', '/nada', 'Esta página no existe'],
  ]) {
    await page.goto(`${stack.urls.panel}${path}`);
    await page.getByRole('heading', { level: 1, name: heading }).waitFor();
    await page.waitForLoadState('networkidle');
    await look(page, screen);
  }
  await page.goto(`${stack.urls.panel}/sesiones/${session.id}`);
  await page.getByRole('heading', { name: 'Nuria, compras' }).waitFor();
  await look(page, 'one session');
  await context.close();
  done();
});

test('both sides of a session read well', async () => {
  const { look, done } = inspector();
  const s = await meet(browser, stack, { desktop: true, name: 'Ana Prieto' });
  await say(s.panel, s.client, 'Hola, Ana');
  await say(s.client, s.panel, 'Hola');
  await look(s.panel, 'room');
  await look(s.client, 'customer inside');

  await s.panel.getByRole('button', { name: 'Controlar' }).click();
  const yes = s.client.getByRole('button', { name: 'Permitir', exact: true });
  // It cannot be answered in the first moment, so that nobody says yes by accident.
  await yes.click({ trial: true });
  await look(s.client, 'question');
  await yes.click();
  await s.panel.getByRole('button', { name: 'Dejar el control' }).waitFor();
  await s.panel.getByRole('button', { name: 'Teclas' }).click();
  await look(s.panel, 'keys of the other computer');
  await s.panel.keyboard.press('Escape');
  for (const name of [/^Archivos/, /^Notas/, /^Datos/]) {
    await s.panel.getByRole('button', { name }).click();
    await look(s.panel, `panel ${name.source}`);
  }

  await s.panel.getByRole('button', { name: 'Finalizar' }).click();
  await s.panel.getByRole('button', { name: 'Finalizar sesión' }).waitFor();
  await look(s.panel, 'finish?');
  await s.panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await s.panel.getByRole('heading', { name: 'Sesión finalizada' }).waitFor();
  await look(s.panel, 'finished');
  await s.client.getByRole('heading', { name: 'La sesión ha terminado' }).waitFor();
  await look(s.client, 'customer after the end');
  await s.close();
  done();
});

test('a session can be held from beginning to end with the keyboard alone', async () => {
  const [tech, client] = await Promise.all([technician(browser, stack), customer(browser, stack)]);
  /** Goes with the tab key to what has that name, as whoever does not use a mouse. */
  const reach = async (page, name) => {
    const passed = [];
    for (let presses = 0; presses < 40; presses += 1) {
      await page.keyboard.press('Tab');
      const { here, seen } = await page.evaluate(() => {
        const at = document.activeElement;
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(at);
        const label =
          at.getAttribute('aria-label') ?? at.labels?.[0]?.textContent ?? at.textContent;
        return {
          here: (label ?? '').replace(/\s+/g, ' ').trim(),
          seen: (outlineStyle !== 'none' && parseFloat(outlineWidth) > 0) || boxShadow !== 'none',
        };
      });
      passed.push(here);
      if (here.startsWith(name)) {
        assert.ok(seen, `«${here}» does not show that it has the focus`);
        return;
      }
    }
    assert.fail(`the tab key never reaches «${name}»: ${passed.join(' > ')}`);
  };

  const { page: panel } = tech;
  await panel.goto(`${stack.urls.panel}/dashboard`);
  await panel.getByRole('heading', { name: 'Sesiones', level: 1 }).waitFor();
  await reach(panel, '¿A quién vas a atender?');
  await panel.keyboard.type('Ana Prieto');
  await panel.keyboard.press('Enter');
  await panel.waitForURL(/\/session\/[A-Z0-9]{5}$/);
  const code = panel.url().slice(-5);

  const { page } = client;
  await page.goto(`${stack.urls.client}/`);
  await reach(page, 'Código de sesión');
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Recibir ayuda' }).waitFor();
  await reach(page, 'He pedido yo esta ayuda');
  await page.keyboard.press('Space');
  await reach(page, 'Entrar y compartir pantalla');
  await page.keyboard.press('Enter');
  await pictureMoves(panel, 'joined with the keyboard');

  await reach(panel, 'Capturar');
  await panel.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Permitir', exact: true }).click({ trial: true });
  await reach(page, 'Permitir');
  await page.keyboard.press('Enter');
  await panel.getByText('Captura guardada en tus descargas.').waitFor();

  await reach(panel, 'Mensaje');
  await panel.keyboard.type('¿Me ves?');
  await panel.keyboard.press('Enter');
  await page.getByRole('log').getByText('¿Me ves?').waitFor();

  await reach(panel, 'Finalizar');
  await panel.keyboard.press('Enter');
  await reach(panel, 'Finalizar sesión');
  await panel.keyboard.press('Enter');
  await panel.getByRole('heading', { name: 'Sesión finalizada' }).waitFor();
  await page.getByRole('heading', { name: 'La sesión ha terminado' }).waitFor();
  assert.deepEqual([...panel.problems, ...page.problems], []);
  await Promise.all([tech.context.close(), client.context.close()]);
});
