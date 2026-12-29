/**
 * A support session has to outlive the network it runs on. Each case cuts one
 * path the way it happens at a customer's: the service restarts, the Wi-Fi
 * drops, the technician reloads the page.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { customer, launch, openSession, pictureMoves, technician } from './actors.mjs';
import { startStack } from './stack.mjs';

let stack, browser;
before(async () => {
  [stack, browser] = await Promise.all([startStack({ relay: true }), launch()]);
}, { timeout: 120_000 });
after(async () => {
  await browser?.close();
  await stack?.stop();
});

async function liveSession() {
  const tech = await technician(browser, stack);
  const client = await customer(browser, stack);
  const { joinUrl } = await openSession(tech.page, stack);
  await client.page.goto(joinUrl);
  await client.page.getByRole('button', { name: 'Compartir pantalla' }).click();
  await pictureMoves(tech.page, 'first connection');
  return {
    panel: tech.page,
    client: client.page,
    async close() {
      await Promise.all([tech.context.close(), client.context.close()]);
    },
  };
}
const say = async (from, to, text) => {
  await from.getByLabel(/^Mensaje/).fill(text);
  await from.getByRole('button', { name: 'Enviar', exact: true }).click();
  await to.getByText(text, { exact: true }).waitFor();
};

test('the session survives a short cut of the signaling service', async () => {
  const s = await liveSession();
  await say(s.panel, s.client, 'Antes del corte');
  stack.cutSignaling();
  await wait(4000);
  stack.restoreSignaling();
  await pictureMoves(s.panel, 'after the cut');
  await say(s.client, s.panel, 'Después del corte');
  assert.ok(await s.panel.getByText('Antes del corte', { exact: true }).isVisible(), 'the chat keeps its history');
  await s.close();
});

test('the session survives a restart of the signaling service', async () => {
  const s = await liveSession();
  await stack.restartSignaling();
  await wait(3000);
  await pictureMoves(s.panel, 'after the restart');
  await say(s.client, s.panel, 'Seguimos aquí');
  await s.close();
});

test('the picture comes back after a network cut, with the same chat', async () => {
  const s = await liveSession();
  await say(s.panel, s.client, 'Antes de perder la red');
  stack.cutMedia();
  try {
    await wait(12_000);
  } finally {
    stack.restoreMedia();
  }
  await pictureMoves(s.panel, 'after the network returned', 30_000);
  await say(s.client, s.panel, 'La red ha vuelto');
  assert.ok(await s.panel.getByText('Antes de perder la red', { exact: true }).isVisible());
  await s.close();
});

test('the technician can reload the page and carry on', async () => {
  const s = await liveSession();
  await s.panel.reload();
  await pictureMoves(s.panel, 'after the reload', 30_000);
  await say(s.client, s.panel, 'Sigo compartiendo');
  await s.close();
});
