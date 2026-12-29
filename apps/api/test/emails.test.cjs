const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  authSessionSchema,
  authenticatedUserSchema,
  invitationSchema,
  requestMagicLinkResponseSchema,
} = require('@lume/protocol');
const { Logger } = require('@nestjs/common');

const { eventually, newEmail, startApi } = require('./support/api.cjs');

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

/** What every message has to respect. */
function review(message, to, language = 'es') {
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
  assert.ok(html.includes(`<html lang="${language}"`));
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

test('each message in the language of whoever asks for it', async () => {
  const owner = await api.company('Ruiz');
  const words = {
    pt: [/^Seu código e link/, /código de acesso é \d{6}.*15 minutos/s, /equipe no Lume/, /7 dias/],
    en: [/^Your code and link/, /code is \d{6}.*15 minutes/s, /its team on Lume/, /7 days/],
  };
  for (const [language, [subject, text, invited, valid]] of Object.entries(words)) {
    const email = newEmail();
    await api.post('/auth/magic-link', {
      body: { email, language },
      schema: requestMagicLinkResponseSchema,
    });
    await api.post('/organizations/me/invitations', {
      token: owner.token,
      body: { email, language },
      status: 201,
      schema: invitationSchema,
    });
    const [access, invitation] = api.mail.to(email);
    for (const message of [access, invitation]) {
      review(message, email, language);
      assert.doesNotMatch(message.text, /\b(correo|enlace|caduca\w*|invitación|botón para)\b/);
    }
    assert.match(access.subject, subject);
    assert.match(access.text, text);
    assert.match(invitation.subject, invited);
    assert.match(invitation.text, valid);
  }
  await api.post('/auth/magic-link', {
    body: { email: newEmail(), language: 'constructor' },
    status: 400,
  });
});

test('a change in how somebody gets in is told to them, in the language of the page', async () => {
  const { noticeMessage } = require('../dist/common/email/messages');
  const { EmailService } = require('../dist/common/email/email.service');
  const email = api.app.get(EmailService);
  const facts = [
    { what: 'on' },
    { what: 'off' },
    { what: 'recovered', left: 7 },
    { what: 'reset', who: 'Ruiz &\r\n<b>Hijos</b>' },
  ];
  for (const language of Object.keys(noticeMessage)) {
    const to = newEmail();
    for (const fact of facts) {
      email.notify({ to, language, ...fact });
    }
    await eventually(() => api.mail.to(to).length === facts.length);
    const messages = api.mail.to(to);
    for (const message of messages) {
      review(message, to, language);
      assert.match(message.text, /http:\/\/panel\.lume\.test\/ajustes/);
      assert.match(message.subject, /Lume$|Lume /);
    }
    assert.equal(new Set(messages.map(({ subject }) => subject)).size, facts.length);
    assert.ok(messages.some(({ text }) => /\b7\b/.test(text)));
    assert.ok(messages.some(({ subject }) => subject.startsWith('Ruiz & <b>Hijos</b> ')));
    if (language !== 'es') {
      for (const { text } of messages) {
        assert.doesNotMatch(text, /\b(correo|desactivado|recuperación|ajustes para|teléfono)\b/);
      }
    }
  }
});

test('a message that cannot leave is said so, and nobody reads the address in the log', async (t) => {
  const written = t.mock.method(Logger.prototype, 'error', () => undefined).mock;
  const email = newEmail();
  api.mail.failing = true;
  t.after(() => (api.mail.failing = false));
  await api.post('/auth/magic-link', { body: { email }, status: 503 });
  const [{ reason }] = written.calls.map(({ arguments: [entry] }) => entry);
  assert.match(reason, /500/);
  assert.match(reason, /mail to \[address\] is down/);
  assert.ok(!JSON.stringify(written.calls.map((call) => call.arguments)).includes(email));

  // What never arrived does not count against asking again.
  api.mail.failing = false;
  await api.askToEnter(email);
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
