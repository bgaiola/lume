const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');

const { apiDir } = require('./support/database.cjs');
const { appConfigLoader } = require('../dist/common/config/app.config');

const secret = () => randomBytes(32).toString('hex');
const production = () => ({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://lume:x@127.0.0.1:1/lume',
  JWT_SECRET: secret(),
  MAGIC_LINK_SECRET: secret(),
  SIGNALING_WEBHOOK_SECRET: secret(),
  TURN_PASSWORD: 'chosen',
});
/** The configuration read from exactly these variables. */
function load(env) {
  const own = process.env;
  process.env = env;
  try {
    return appConfigLoader();
  } finally {
    process.env = own;
  }
}
/** Refuses to start, naming the variable and never its value. */
function refused(name, changes) {
  const env = { ...production(), ...changes };
  assert.throws(
    () => load(env),
    ({ message }) => {
      assert.match(message, new RegExp(`- ${name}: `));
      for (const [variable, value] of Object.entries(env)) {
        if (/SECRET|PASSWORD|TOKEN/.test(variable) && value) {
          assert.ok(!message.includes(value), `the message shows ${variable}`);
        }
      }
      return true;
    },
  );
}

test('production does not start with the secrets of this repository', () => {
  assert.equal(load(production()).nodeEnv, 'production');
  const names = ['JWT_SECRET', 'MAGIC_LINK_SECRET', 'SIGNALING_WEBHOOK_SECRET'];
  for (const name of names) {
    for (const value of [
      'dev_signaling_webhook_secret_change_me',
      'replace_me_with_64_random_hex_chars',
      'CHANGE-ME-CHANGE-ME-CHANGE-ME-CHANGE-ME',
      'a'.repeat(64),
      '0123'.repeat(16),
    ]) {
      refused(name, { [name]: value });
    }
  }
  refused('SIGNALING_WEBHOOK_SECRET', { SIGNALING_WEBHOOK_SECRET: undefined });
  refused('JWT_SECRET', { JWT_SECRET: undefined });
  refused('JWT_SECRET', { JWT_SECRET: 'Sh0rt!' });
});

test('production does not use one secret for two things', () => {
  const same = secret();
  refused('MAGIC_LINK_SECRET', { JWT_SECRET: same, MAGIC_LINK_SECRET: same });
  refused('SIGNALING_WEBHOOK_SECRET', { JWT_SECRET: same, SIGNALING_WEBHOOK_SECRET: same });
  refused('SIGNALING_WEBHOOK_SECRET', { MAGIC_LINK_SECRET: same, SIGNALING_WEBHOOK_SECRET: same });
});

test('production needs one relay that is really its own', () => {
  refused('TURN_PASSWORD', { TURN_PASSWORD: undefined });
  refused('TURN_PASSWORD', { TURN_PASSWORD: '' });
  refused('TURN_PASSWORD', { TURN_PASSWORD: 'lume_dev_turn_password' });
  refused('TURN_PASSWORD', { TURN_PASSWORD: undefined, CLOUDFLARE_TURN_TOKEN_ID: 'only-half' });
  load({
    ...production(),
    TURN_PASSWORD: undefined,
    CLOUDFLARE_TURN_TOKEN_ID: 'id',
    CLOUDFLARE_TURN_API_TOKEN: 'token',
  });
});

test('the limits are only relaxed outside production', () => {
  for (const value of ['100', '0.5']) {
    refused('RATE_LIMIT_FACTOR', { RATE_LIMIT_FACTOR: value });
  }
  load({ ...production(), RATE_LIMIT_FACTOR: '1' });
  const development = { ...production(), NODE_ENV: 'development' };
  assert.equal(load({ ...development, RATE_LIMIT_FACTOR: '100' }).rateLimitFactor, 100);
  assert.equal(load(development).rateLimitFactor, 1);
  for (const value of ['0', '-1', 'many']) {
    assert.throws(() => load({ ...development, RATE_LIMIT_FACTOR: value }), /RATE_LIMIT_FACTOR/);
  }
});

test('signaling is reached at its public address unless told otherwise', () => {
  const at = (env) => load({ ...production(), ...env }).signalingInternalUrl;
  assert.equal(
    at({ LUME_SIGNALING_PUBLIC_URL: 'wss://signaling.lume.test' }),
    'https://signaling.lume.test',
  );
  assert.equal(at({ LUME_SIGNALING_PUBLIC_URL: 'ws://localhost:3001/' }), 'http://localhost:3001');
  assert.equal(
    at({ LUME_SIGNALING_PUBLIC_URL: 'https://signaling.lume.test' }),
    'https://signaling.lume.test',
  );
  assert.equal(at({ SIGNALING_INTERNAL_URL: 'http://signaling:3001/' }), 'http://signaling:3001');
  assert.equal(at({ SIGNALING_INTERNAL_URL: '' }), 'http://localhost:3001');
});

test('messages leave with our name unless told otherwise', () => {
  const { emailFrom, emailReplyTo } = load(production());
  assert.deepEqual([emailFrom, emailReplyTo], ['Lume <acceso@lumeapp.es>', 'info@prosolid3d.com']);
});

test('the process itself stops, and its log says why without saying the secret', async () => {
  const own = secret();
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDir,
    env: { PATH: process.env.PATH, ...production(), JWT_SECRET: own, MAGIC_LINK_SECRET: own },
  });
  let output = '';
  for (const pipe of [child.stdout, child.stderr]) {
    pipe.on('data', (data) => (output += data));
  }
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
  assert.match(output, /MAGIC_LINK_SECRET: must not be the same secret as JWT_SECRET/);
  assert.ok(!output.includes(own));
});
