const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isStart, policy, start } = require('./page.cjs');
const { app } = require('../src-tauri/tauri.conf.json');

test('the page can do the same on the three systems', () => {
  // The other window also talks to its page through these.
  const own = ' ipc: http://ipc.localhost';
  assert.equal(app.security.csp.replace(own, ''), policy('public'));
});

test('no other page is shown', () => {
  for (const rest of ['', '?code=K7M2P', '?lang=pt#x']) {
    assert.ok(isStart(`${start}${rest}`), rest);
    assert.ok(isStart(`lume://app/${rest}`), rest);
  }
  for (const address of [
    '',
    'about:blank',
    'https://lumeapp.es/',
    'lume://app/licencias.txt',
    'lume://app/index.html/x',
    'lume://app.example.com/',
    'lume://other/index.html',
    'file:///index.html',
  ]) {
    assert.ok(!isStart(address), address);
  }
});
