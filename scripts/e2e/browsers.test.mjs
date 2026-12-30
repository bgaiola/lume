/**
 * The same session in the browsers that are not Chrome or Edge: each engine is
 * the technician once and the customer once. Safari's is also the one inside
 * the application for Mac, whose own side is imitated here as in the others.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';

import {
  allow,
  customer,
  framedBy,
  launch,
  meet,
  openSession,
  pictureMoves,
  placeOf,
  say,
  technician,
  until,
  watchVideo,
} from './actors.mjs';
import { startStack } from './stack.mjs';

let stack, firefox, safari;
before(
  async () => {
    [stack, firefox, safari] = await Promise.all([
      startStack({ secure: true }),
      launch('firefox'),
      launch('webkit'),
    ]);
  },
  { timeout: 120_000 },
);
after(async () => {
  await Promise.all([firefox?.close(), safari?.close()]);
  await stack?.stop();
});

const sample = (size) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + 7) % 251));

test('from Firefox, the technician works on a Mac', async () => {
  const s = await meet(firefox, stack, {
    elsewhere: safari,
    desktop: 'macos',
    name: 'Ana Prieto',
  });
  await say(s.panel, s.client, 'Buenos días');
  await say(s.client, s.panel, 'No puedo imprimir');

  await s.panel.getByRole('button', { name: 'Controlar' }).click();
  await allow(s.client, 'use el ratón y el teclado');
  await s.panel.getByRole('button', { name: 'Dejar el control' }).waitFor();
  await s.panel.mouse.click(...(await placeOf(s.panel, 0.25, 0.25)));
  const down = await until('the click', async () =>
    (await s.actions()).find(({ kind }) => kind === 'down'),
  );
  assert.ok(Math.abs(down.x - 0.25) < 0.004 && Math.abs(down.y - 0.25) < 0.004);
  await s.panel.keyboard.type('Cocina señora Muñoz, 3.450 €');
  const written = (text) => () => s.client.evaluate((all) => window.testMachine.text === all, text);
  await until('the text', written('Cocina señora Muñoz, 3.450 €'));
  await s.panel.mouse.wheel(0, 300);
  await until('the wheel', async () => (await s.actions()).some(({ kind }) => kind === 'wheel'));
  // Their Ctrl, or the Command of their own Mac, is the Command of the other keyboard.
  await s.panel.keyboard.press('ControlOrMeta+a');
  await until('a shortcut', async () =>
    (await s.actions()).some(({ key, modifiers }) => key === 'a' && modifiers?.[0] === 'meta'),
  );

  // What they copied in their own computer is pasted in the other.
  await s.panel.getByRole('button', { name: 'Portapapeles', exact: true }).click();
  await allow(s.client, 'copie y pegue texto');
  await s.panel.getByRole('button', { name: 'Portapapeles compartido' }).waitFor();
  const message = s.panel.getByLabel('Mensaje', { exact: true });
  await message.fill(' (IVA aparte)');
  await message.press('ControlOrMeta+a');
  await message.press('ControlOrMeta+c');
  await s.panel.locator('video').click();
  await s.panel.keyboard.press('ControlOrMeta+v');
  await until('the paste', written('Cocina señora Muñoz, 3.450 € (IVA aparte)'));
  await message.fill('');

  await s.panel.getByRole('button', { name: 'Grabar' }).click();
  await allow(s.client, 'grabe en vídeo');
  await s.panel.getByRole('button', { name: 'Parar la grabación' }).waitFor();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const [video] = await Promise.all([
    s.panel.waitForEvent('download'),
    s.panel.getByRole('button', { name: 'Parar la grabación' }).click(),
  ]);
  const playable = await watchVideo(s.panel, await readFile(await video.path()));
  assert.equal(playable.width, 1920);
  assert.ok(playable.length > 1, JSON.stringify(playable));
  await s.close();
});

test('from Safari, the technician helps somebody with Firefox', async () => {
  const s = await meet(safari, stack, { elsewhere: firefox, name: 'Taller Norte' });
  await say(s.panel, s.client, 'Buenos días');
  await say(s.client, s.panel, 'No puedo imprimir');

  const plan = sample(1_200_345);
  await s.client.getByRole('button', { name: /^Archivos/ }).click();
  await s.client
    .locator('input[type=file]')
    .setInputFiles({ name: 'plano cocina.pdf', mimeType: 'application/pdf', buffer: plan });
  await s.panel.getByRole('button', { name: /^Archivos/ }).click();
  const [arrived] = await Promise.all([
    s.panel.waitForEvent('download'),
    s.panel
      .getByRole('list', { name: 'Archivos de la sesión' })
      .getByRole('button', { name: 'Guardar' })
      .click(),
  ]);
  assert.ok(plan.equals(await readFile(await arrived.path())), 'the same bytes');
  await s.panel
    .locator('input[type=file]')
    .setInputFiles({ name: 'guía.pdf', mimeType: 'application/pdf', buffer: plan });
  const [saved] = await Promise.all([
    s.client.waitForEvent('download'),
    s.client.getByRole('button', { name: 'Recibir' }).click(),
  ]);
  assert.ok(plan.equals(await readFile(await saved.path())), 'the same bytes');

  await s.panel.getByRole('button', { name: 'Capturar' }).click();
  const [picture] = await Promise.all([
    s.panel.waitForEvent('download'),
    allow(s.client, 'guarde imágenes de lo que compartes'),
  ]);
  assert.equal((await readFile(await picture.path())).subarray(1, 4).toString(), 'PNG');

  await s.client.getByRole('button', { name: 'Hablar' }).click();
  await s.panel.getByText('tiene el micrófono abierto').waitFor();

  // A reload in the middle, and they are together again.
  await s.panel.reload();
  await pictureMoves(s.panel, 'after the reload', 30_000);
  await s.panel.getByRole('button', { name: 'Finalizar' }).click();
  await s.panel.getByRole('button', { name: 'Finalizar sesión' }).click();
  await s.panel.getByText('Sesión finalizada').waitFor();
  await s.client.getByText('La sesión ha terminado').waitFor();
  await s.close();
});

test('from inside FABBRO, the customer gets help with Firefox and with Safari', async () => {
  for (const [theirs, other] of [
    [firefox, safari],
    [safari, firefox],
  ]) {
    const [tech, client] = await Promise.all([technician(other, stack), customer(theirs, stack)]);
    const { session } = await openSession(tech.page, stack, 'Desde FABBRO');
    const inside = await framedBy('https://fabbroapp.es', client.page, stack, session.code);
    await inside.getByLabel('He pedido yo esta ayuda').check();
    await inside.getByRole('button', { name: 'Entrar y compartir pantalla' }).click();
    await pictureMoves(tech.page, 'inside another program');
    // That program does not lend the microphone, so nobody is offered to talk.
    assert.equal(await inside.getByRole('button', { name: 'Hablar' }).count(), 0);
    await tech.page.getByRole('button', { name: 'Finalizar' }).click();
    await tech.page.getByRole('button', { name: 'Finalizar sesión' }).click();
    await inside.getByText('La sesión ha terminado').waitFor();
    assert.deepEqual([...tech.page.problems, ...client.page.problems], []);
    await Promise.all([tech.context.close(), client.context.close()]);
  }
});
