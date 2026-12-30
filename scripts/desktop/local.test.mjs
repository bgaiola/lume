import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file) =>
  JSON.parse(readFileSync(new URL(`../../apps/desktop/${file}`, import.meta.url), 'utf8'));

test('the application that holds a session in the tests only changes its servers', () => {
  const { $schema, app, build } = read('src-tauri/tauri.conf.json');
  const csp = Object.entries({
    'https://api.lumeapp.es': 'http://localhost:3000',
    'https://signaling.lumeapp.es': 'http://localhost:3001',
    'wss://signaling.lumeapp.es': 'ws://localhost:3001',
  }).reduce((rules, [theirs, ours]) => rules.replace(theirs, ours), app.security.csp);
  assert.deepEqual(read('test/local.conf.json'), {
    $schema,
    build: { beforeBuildCommand: `${build.beforeBuildCommand} --local` },
    app: { security: { csp } },
    bundle: { macOS: { infoPlist: '../test/local.plist' } },
  });
});
