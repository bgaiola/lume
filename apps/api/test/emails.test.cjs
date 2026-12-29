const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  authSessionSchema,
  authenticatedUserSchema,
  invitationSchema,
  requestMagicLinkResponseSchema,
} = require('@lume/protocol');
const { Logger } = require('@nestjs/common');

const { newEmail, startApi } = require('./support/api.cjs');

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

/** What every message has to respect. */
function review(message, to) {
  assert.deepEqual([message.from, message.to], ['Lume <acceso@lumeapp.es>', to]);
  assert.equal(message.reply_to, 'soporte@lumeapp.es');
  const { html, text, subject } = message;
  for (const written of [html, text, subject]) {
    assert.doesNotMatch(written, /[—–]/, 'no long dashes');
    assert.doesNotMatch(written, /\p{Extended_Pictographic}/u, 'no emojis');
    assert.doesNotMatch(written, /undefined|null|\[object/);
  }
  assert.doesNotMatch(html, /radius|gradient|shadow|flex|grid|<style|<script|<img/i);
  for (const colour of ['#f6f5f3', '#ffffff', '#d9d7d2', '#1a1c1b', '#b9ff66']) {
    assert.ok(html.includes(colour), `the colour ${colour} of the brand`);
  }
  assert.match(html, /<html lang="es"/);
  assert.match(html, />\s*Lume\s*</);
  const tables = html.match(/<table[^>]*>/g);
  assert.ok(tables.length > 1 && tables.every((table) => table.includes('role="presentation"')));
}

test('without a mail key the log is the mailbox, and only outside production', async (t) => {
  const written = t.mock.method(Logger.prototype, 'warn', () => undefined).mock;
  const about = (address) =>
    written.calls.map(({ arguments: [entry] }) => entry).filter((entry) => entry.to === address);
  const without = async (env) => {
    const other = await startApi({ database: api.database, env: { RESEND_API_KEY: '', ...env } });
    t.after(() => other.stop());
    return other;
  };
  const here = await without({});
  const email = newEmail();
  await here.post('/auth/magic-link', { body: { email }, schema: requestMagicLinkResponseSchema });
  const [{ url, code }] = about(email);
  assert.match(url, /\/auth\/callback\?token=/);
  await here.post('/auth/email-code', { body: { email, code }, schema: authSessionSchema });

  const production = await without({ NODE_ENV: 'production', RATE_LIMIT_FACTOR: '1' });
  const other = newEmail();
  await production.post('/auth/magic-link', { body: { email: other }, status: 503 });
  assert.deepEqual(about(other), []);
});

test('the access message', async () => {
  const email = newEmail();
  const { code, href } = await api.askToEnter(email);
  const [message] = api.mail.to(email);
  review(message, email);
  assert.match(message.subject, /Lume/);
  assert.ok(href.startsWith('http://panel.lume.test/auth/callback?token='));
  assert.match(message.text, new RegExp(`código de acceso es ${code}`));
  assert.match(message.text, /15 minutos/);
  assert.doesNotMatch(message.text, /<|&amp;/, 'the text version is only text');
});

test('the invitation, whatever people call themselves', async () => {
  const owner = await api.company('Ruiz &\r\n<b>Hijos</b> "SL"');
  await api.patch('/users/me', {
    token: owner.token,
    body: { name: `<img src=x onerror="alert('1')"> O'Hara` },
    schema: authenticatedUserSchema,
  });
  const email = newEmail();
  await api.post('/organizations/me/invitations', {
    token: owner.token,
    body: { email, role: 'ADMIN' },
    status: 201,
    schema: invitationSchema,
  });
  const [message] = api.mail.to(email);
  review(message, email);
  assert.ok(message.html.includes('Ruiz &amp; &lt;b&gt;Hijos&lt;/b&gt; &quot;SL&quot;'));
  assert.ok(message.text.includes('Ruiz & <b>Hijos</b> "SL"'));
  assert.ok(message.subject.includes('Ruiz & <b>Hijos</b> "SL"'), 'on one line');
  assert.ok(
    message.html.includes('&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt; O&#39;Hara'),
  );
  assert.match(message.text, /7 días/);
});
