const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { authSessionSchema, requestMagicLinkResponseSchema } = require('@lume/protocol');

const { newEmail, startApi } = require('./support/api.cjs');

const panel = process.env.LUME_TEST_PANEL_URL;

let api;
before(async () => {
  api = await startApi({ env: panel ? { LUME_PUBLIC_URL: panel } : {} });
});
after(() => api.stop());

const either = [200, 401];
const byCode = (email, code, status) =>
  api.send('POST', '/auth/email-code', {
    body: { email, code },
    status,
    schema: authSessionSchema,
  });
const byLink = (token, status) =>
  api.send('POST', '/auth/magic-link/callback', {
    body: { token },
    status,
    schema: authSessionSchema,
  });

test('code and link share a single use, including concurrent use', async () => {
  for (const mode of ['code', 'link', 'together']) {
    const email = newEmail();
    const { code, token } = await api.askToEnter(email);
    const numeric = () => byCode(email, code, either);
    const link = () => byLink(token, either);
    const results =
      mode === 'together'
        ? await Promise.all([numeric(), link()])
        : mode === 'code'
          ? [await numeric(), await link()]
          : [await link(), await numeric()];
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 401]);
    assert.equal(results.find(({ status }) => status === 200).body.user.email, email);
  }
});

test('wrong entries are limited, expired numbers are refused', async () => {
  const email = newEmail();
  const { code, token } = await api.askToEnter(email);
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  for (let i = 0; i < 5; i += 1) {
    await byCode(email, wrong, 401);
  }
  await byCode(email, code, 401);
  await byLink(token, 200);

  const expired = newEmail();
  const message = await api.askToEnter(expired);
  await api.prisma.emailLoginCode.updateMany({
    where: { email: expired },
    data: { expiresAt: new Date(0) },
  });
  await byCode(expired, message.code, 401);
});

test('a resend selects the last request and new requests are limited per address', async () => {
  const email = newEmail();
  await api.askToEnter(email);
  let latest;
  for (let i = 0; i < 4; i += 1) {
    latest = await api.askToEnter(email);
  }
  await api.post('/auth/magic-link', { body: { email }, status: 429 });
  await byCode(email, latest.code, 200);
});

test('a message that could not be sent is said to be so, and can be asked for again', async () => {
  const email = newEmail();
  api.mail.failing = true;
  const answer = await api.post('/auth/magic-link', { body: { email }, status: 503 });
  assert.doesNotMatch(answer.message, /mail is down/, 'the provider is not quoted');
  api.mail.failing = false;
  assert.equal(await api.prisma.emailLoginCode.count({ where: { email } }), 0);
  await api.askToEnter(email);
});

test('the address is not case sensitive, and nothing but an address is accepted', async () => {
  const email = newEmail();
  await api.post('/auth/magic-link', {
    body: { email: ` ${email.toUpperCase()} ` },
    schema: requestMagicLinkResponseSchema,
  });
  assert.equal(api.mail.to(email).length, 1);
  for (const body of [{}, { email: 'ana' }, { email: ['a@example.invalid'] }, 'x']) {
    await api.post('/auth/magic-link', { body, status: 400 });
  }
});

test(
  'an iPhone reads the message and enters either way',
  { skip: panel ? false : 'needs LUME_TEST_PANEL_URL, a panel already being served' },
  async () => {
    const { webkit, devices } = await import('playwright-core');
    const browser = await webkit.launch();
    try {
      for (const mode of ['code', 'new-tab-code', 'link']) {
        const context = await browser.newContext(devices['iPhone 13']);
        await context.route('**/v1/**', async (route) => {
          const { pathname, search } = new URL(route.request().url());
          await route.fulfill({
            response: await route.fetch({ url: api.origin + pathname + search }),
          });
        });
        const page = await context.newPage();
        const email = newEmail();
        await page.goto(`${panel}/login`);
        await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
        await page.getByRole('button', { name: 'Enviar correo de acceso' }).tap();
        const field = page.getByLabel('Código de acceso', { exact: true });
        await field.waitFor();
        const { code, href } = api.readAccessMail(api.mail.to(email).at(-1));
        const tab = await context.newPage();
        await tab.goto(href);
        const enter = tab.getByRole('button', { name: 'Entrar en Lume' });
        await enter.waitFor();
        if (mode === 'link') {
          await enter.tap();
          await tab.getByRole('link', { name: 'Nueva sesión' }).last().waitFor();
        } else {
          await tab.close();
          if (mode === 'new-tab-code') {
            await page.reload();
            await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
            await page.getByRole('button', { name: 'Ya tengo un código' }).tap();
          }
          await field.fill(code);
          await page.getByRole('button', { name: 'Entrar con el código' }).tap();
          await page.getByRole('link', { name: 'Nueva sesión' }).last().waitFor();
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }
  },
);
