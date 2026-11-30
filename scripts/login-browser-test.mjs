import assert from 'node:assert/strict';
import { chromium, devices, webkit } from 'playwright-core';

const panel = process.env.LUME_PANEL_URL ?? 'http://127.0.0.1:5378';
const useWebKit = process.env.LUME_TEST_BROWSER === 'webkit';
const browser = useWebKit
  ? await webkit.launch()
  : await chromium.launch({ executablePath: process.env.LUME_TEST_CHROME });

try {
  const context = await browser.newContext(devices['iPhone 13']);
  await context.route('**/v1/sessions?*', (route) =>
    route.fulfill({ json: { sessions: [], nextCursor: null } }),
  );
  let used = false;
  await context.route('**/v1/auth/magic-link/callback', (route) => {
    if (used) {
      return route.fulfill({
        status: 401,
        json: {
          error: 'Unauthorized',
          statusCode: 401,
          message: 'Magic link is invalid or expired',
        },
      });
    }
    used = true;
    return route.fulfill({
      json: {
        user: { id: 'test', email: 'test@example.invalid' },
        accessToken: 'test-session',
        accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
  });
  const link = panel + '/auth/callback?token=test-link';
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  // A new link signs in on the first visit, including in a mobile browser.
  await page.goto(link);
  await page.getByRole('button', { name: 'Entrar en Lume' }).tap();
  await page.getByRole('link', { name: 'Nueva sesión' }).last().waitFor();
  assert.equal(new URL(page.url()).pathname, '/dashboard');

  // Reopening the same message while already signed in offers the existing session.
  await page.goto(link);
  await page.getByRole('button', { name: 'Entrar en Lume' }).tap();
  await page.getByRole('link', { name: 'Abrir mi panel' }).tap();
  await page.getByRole('link', { name: 'Nueva sesión' }).last().waitFor();

  // A browser without a session must request a new link, also when no token arrived.
  await page.evaluate(() => localStorage.clear());
  for (const target of [link, panel + '/auth/callback']) {
    await page.goto(target);
    if (target === link) await page.getByRole('button', { name: 'Entrar en Lume' }).tap();
    await page.getByRole('link', { name: 'Pedir otro enlace' }).tap();
    await page.getByLabel('Correo electrónico').waitFor();
    assert.equal(new URL(page.url()).pathname, '/login');
  }
  console.log('Mobile sign-in and recovery verified.');
} finally {
  await browser.close();
}
