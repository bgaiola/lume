import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const panel = process.env.LUME_PANEL_URL ?? 'http://127.0.0.1:5238';
const client = process.env.LUME_CLIENT_URL ?? 'http://127.0.0.1:5239';
const browser = await chromium.launch({ executablePath: process.env.LUME_TEST_CHROME });
const sample = {
  id: 'sample',
  code: 'ABC23',
  createdAt: '2026-11-30T09:00:00Z',
  status: 'ENDED',
  hostUserId: 'sample-user',
  clientName: 'Cliente de prueba',
};

async function fits(page) {
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    'No horizontal scroll',
  );
}
async function inView(locator) {
  const box = await locator.boundingBox();
  const viewport = locator.page().viewportSize();
  assert.ok(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1,
    'Primary action visible without scrolling',
  );
}
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    await page.goto(client);
    await page.locator('#session-code').waitFor();
    await inView(page.locator('#session-code'));
    await page.locator('#session-code').focus();
    await page.keyboard.press('Enter');
    assert.match(await page.getByRole('alert').innerText(), /5 caracteres/);
    await fits(page);
    await page.goto(panel + '/login');
    await page.getByRole('button', { name: 'Enviar correo de acceso' }).waitFor();
    await inView(page.locator('#email'));
    await fits(page);
    await page.evaluate(() => {
      localStorage.setItem(
        'lume-auth',
        JSON.stringify({
          version: 0,
          state: {
            user: { id: 'sample-user', name: 'Técnico de prueba', email: 'qa@example.invalid' },
            accessToken: 'sample',
            accessTokenExpiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        }),
      );
    });
    await page.route('**/v1/sessions?*', (route) => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor');
      return route.fulfill({
        json: cursor
          ? {
              sessions: [{ ...sample, id: 'older', code: 'DEF34', clientName: 'Sesión anterior' }],
              nextCursor: null,
            }
          : {
              sessions: [
                sample,
                {
                  ...sample,
                  id: 'open',
                  code: 'ABC45',
                  status: 'PENDING',
                  clientName: 'Sesión abierta',
                },
              ],
              nextCursor: 'sample',
            },
      });
    });
    await page.goto(panel + '/dashboard');
    await page.getByText(sample.clientName).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Abrir sesión ABC23' }).count(), 0);
    await page.getByRole('link', { name: 'Abrir sesión ABC45' }).waitFor();
    await page.getByRole('button', { name: 'Ver más sesiones' }).click();
    await page.getByText('Sesión anterior').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Ver más sesiones' }).count(), 0);
    await inView(page.getByRole('link', { name: 'Nueva sesión', exact: true }).last());
    await fits(page);
    await page.getByRole('link', { name: 'Nueva sesión', exact: true }).last().click();
    await inView(page.getByRole('button', { name: 'Crear sesión' }));
    await fits(page);
    await page.close();
  }
  console.log('Entrada, teclado, acceso, historial y creación verificados a 390 y 1440 px.');
} finally {
  await browser.close();
}
