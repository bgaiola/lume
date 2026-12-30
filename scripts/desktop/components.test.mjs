import assert from 'node:assert/strict';
import { test } from 'node:test';

import { writeNotice } from '../site/licenses.mjs';
import { fromPage } from './components.mjs';

test('the list of the page has everything that its licences name', () => {
  const line = '='.repeat(78);
  const notice = writeNotice([
    { title: 'react 19.3.0', license: 'MIT', home: 'https://react.dev/', text: 'MIT License' },
    // Some texts have lines like the one between two packages.
    { title: '@scope/part 1.0.0-rc.2', license: 'Apache-2.0', text: `Text\n\n${line.slice(1)}\n` },
    { title: 'Inter', license: 'OFL-1.1', text: 'Copyright' },
  ]);
  assert.deepEqual(fromPage(notice), [
    {
      type: 'library',
      name: '@scope/part',
      version: '1.0.0-rc.2',
      purl: 'pkg:npm/%40scope/part@1.0.0-rc.2',
      licenses: [{ expression: 'Apache-2.0' }],
    },
    { type: 'data', name: 'Inter', licenses: [{ expression: 'OFL-1.1' }] },
    {
      type: 'library',
      name: 'react',
      version: '19.3.0',
      purl: 'pkg:npm/react@19.3.0',
      licenses: [{ expression: 'MIT' }],
    },
  ]);
});
