/**
 * What broke a page once is watched by the lint. These rules name files, and
 * a name that matches nothing says nothing, so here each one has to complain.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('../..', import.meta.url));
const mistakes = {
  'looks behind': 'export const price = /(?<=€)\\d/;',
  'What an effect returns': 'useEffect(() => scrollTo(0, 0));',
  willReadFrequently: "canvas.getContext('2d', { alpha: false });",
};
const fine = `useEffect(() => {
  scrollTo(0, 0);
});
canvas.getContext('2d', { alpha: false, willReadFrequently: true });
`;

for (const where of ['apps/web', 'apps/client-web', 'packages/ui', 'packages/webrtc']) {
  test(`the rules for a browser apply in ${where}`, async () => {
    const lint = new ESLint({ cwd: path.join(root, where) });
    const complaints = async (code) => {
      const [{ messages }] = await lint.lintText(code, {
        filePath: path.join(root, where, 'src/example.ts'),
      });
      return messages.filter(({ ruleId }) => ruleId === 'no-restricted-syntax');
    };
    for (const [reason, code] of Object.entries(mistakes)) {
      const found = await complaints(code);
      assert.equal(found.length, 1, `${reason}: ${code}`);
      assert.ok(found[0].message.includes(reason), found[0].message);
    }
    assert.deepEqual(await complaints(fine), []);
  });
}
