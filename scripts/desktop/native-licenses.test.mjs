import assert from 'node:assert/strict';
import { test } from 'node:test';

import { choose } from './native-licenses.mjs';

test('of several licences the easiest one is followed', () => {
  for (const [expression, expected] of [
    ['MIT', ['MIT']],
    ['Apache-2.0 OR MIT', ['MIT']],
    ['Apache-2.0/MIT', ['MIT']],
    ['Apache-2.0 / MIT', ['MIT']],
    ['GPL-3.0-only OR Zlib', ['Zlib']],
    ['Apache-2.0 AND MIT', ['Apache-2.0', 'MIT']],
    ['(MIT OR Apache-2.0) AND IJG', ['MIT', 'IJG']],
    ['(MIT OR Apache-2.0) AND (MIT OR Unlicense)', ['MIT']],
    ['Apache-2.0 WITH LLVM-exception OR GPL-2.0-only', ['Apache-2.0']],
    // The second one is GPL and MIT at once.
    ['MPL-2.0 OR GPL-2.0-only AND MIT', ['MPL-2.0']],
  ]) {
    assert.deepEqual(choose(expression), expected, expression);
  }
});

test('nobody ships what nobody has read', () => {
  for (const expression of [
    'GPL-3.0-only',
    'MIT AND GPL-3.0-only',
    'mit',
    'LicenseRef-Own OR SSPL-1.0',
  ]) {
    assert.equal(choose(expression), null, expression);
  }
  for (const expression of ['', 'MIT OR', 'AND MIT', '(MIT', 'MIT)', 'MIT Zlib', 'MIT WITH']) {
    assert.throws(() => choose(expression), /not a licence/, expression);
  }
});
