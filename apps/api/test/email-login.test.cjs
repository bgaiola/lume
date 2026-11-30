const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { setTimeout: wait } = require('node:timers/promises');

test(
  'Email sign-in with one code or link',
  { skip: !process.env.LUME_TEST_DATABASE_URL },
  async (t) => {
    const db = new URL(process.env.LUME_TEST_DATABASE_URL);
    assert.ok(
      ['127.0.0.1', 'localhost'].includes(db.hostname) && db.pathname === '/lume_email_test',
    );
    process.env.DATABASE_URL = db.href;
    process.env.NODE_ENV = 'test';
    process.env.LUME_PUBLIC_URL = process.env.LUME_TEST_PANEL_URL || 'http://127.0.0.1:5378';
    process.env.MAGIC_LINK_SECRET = randomUUID();
    process.env.JWT_SECRET = randomUUID();
    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('../dist/app.module');
    const { EmailService } = require('../dist/modules/auth/email.service');
    const { PrismaService } = require('../dist/common/prisma/prisma.service');
    const app = await NestFactory.create(AppModule, { logger: false });
    t.after(() => app.close());
    const messages = new Map();
    // Capture the rendered message at the mail-provider boundary.
    app.get(EmailService).resend = {
      emails: {
        send: async (msg) => {
          messages.set(msg.to, msg);
          return { data: {}, error: null };
        },
      },
    };
    const prisma = app.get(PrismaService);
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    const api = await app.getUrl();
    const post = (path, body) =>
      fetch(api + '/v1/auth/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const newEmail = () => randomUUID() + '@example.invalid';
    function delivered(email) {
      const mail = messages.get(email);
      assert.ok(mail, 'mail delivered to test inbox');
      const code = mail.text.match(/código de acceso es (\d{6})\b/)?.[1];
      const href = mail.html.match(/href="([^"]+)"/)?.[1];
      assert.ok(
        code && href && mail.html.includes(code) && mail.text.includes(href),
        'HTML and text agree',
      );
      return { code, href, token: new URL(href).searchParams.get('token') };
    }
    async function issue(email) {
      assert.equal((await post('magic-link', { email })).status, 200);
      return delivered(email);
    }
    await t.test('code and link share a single use, including concurrent use', async () => {
      for (const mode of ['code', 'link', 'together']) {
        const email = newEmail();
        const { code, token } = await issue(email);
        const numeric = () => post('email-code', { email, code });
        const link = () => post('magic-link/callback', { token });
        const results =
          mode === 'together'
            ? await Promise.all([numeric(), link()])
            : mode === 'code'
              ? [await numeric(), await link()]
              : [await link(), await numeric()];
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
        const session = await results.find((r) => r.ok).json();
        assert.equal(session.user.email, email);
      }
    });
    await t.test('wrong entries are limited, expired numbers are refused', async () => {
      await wait(1100);
      const email = newEmail();
      const { code, token } = await issue(email);
      const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
      for (let i = 0; i < 5; i++)
        assert.equal((await post('email-code', { email, code: wrong })).status, 401);
      await wait(1100);
      assert.equal((await post('email-code', { email, code })).status, 401);
      assert.equal((await post('magic-link/callback', { token })).status, 200);
      const expired = newEmail();
      const message = await issue(expired);
      await prisma.emailLoginCode.updateMany({
        where: { email: expired },
        data: { expiresAt: new Date(0) },
      });
      assert.equal((await post('email-code', { email: expired, code: message.code })).status, 401);
    });
    await t.test(
      'a resend selects the last request and new requests are limited per email',
      async () => {
        await wait(1100);
        const email = newEmail();
        await issue(email);
        let latest;
        for (let i = 0; i < 4; i++) latest = await issue(email);
        await wait(1100);
        assert.equal((await post('magic-link', { email })).status, 429);
        assert.equal((await post('email-code', { email, code: latest.code })).status, 200);
      },
    );
    if (process.env.LUME_TEST_PANEL_URL)
      await t.test('iPhone browser reads the email then enters via either option', async () => {
        const { webkit, devices } = await import('playwright-core');
        const browser = await webkit.launch();
        try {
          for (const mode of ['code', 'new-tab-code', 'link']) {
            const context = await browser.newContext(devices['iPhone 13']);
            await context.route('**/v1/**', async (route) => {
              const response = await route.fetch({
                url:
                  api +
                  new URL(route.request().url()).pathname +
                  new URL(route.request().url()).search,
              });
              await route.fulfill({ response });
            });
            const page = await context.newPage();
            const email = newEmail();
            await page.goto(process.env.LUME_TEST_PANEL_URL + '/login');
            await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
            await page.getByRole('button', { name: 'Enviar correo de acceso' }).tap();
            const field = page.getByLabel('Código de acceso', { exact: true });
            await field.waitFor();
            const { code, href } = delivered(email);
            const tab = await context.newPage();
            await tab.goto(href);
            const enter = tab.getByRole('button', { name: 'Entrar en Lume' });
            await enter.waitFor();
            if (mode !== 'link') {
              await tab.close();
              if (mode === 'new-tab-code') {
                await page.reload();
                await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
                await page.getByRole('button', { name: 'Ya tengo un código' }).tap();
              }
              await field.fill(code);
              await page.getByRole('button', { name: 'Entrar con el código' }).tap();
              await page.getByRole('link', { name: 'Nueva sesión' }).last().waitFor();
            } else {
              await enter.tap();
              await tab.getByRole('link', { name: 'Nueva sesión' }).last().waitFor();
            }
            await context.close();
          }
        } finally {
          await browser.close();
        }
      });
  },
);
