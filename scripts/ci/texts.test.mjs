/**
 * The three languages say the same: every sentence of the interface is in every
 * dictionary, with the same blanks to fill in, and nothing is written where no
 * dictionary can reach it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { root, sentencesOf } from './texts.mjs';

const read = (project, language) =>
  JSON.parse(readFileSync(path.join(root, project, `src/texts/${language}.json`), 'utf8'));
const blanks = (text) => (text.match(/\{\w+\}/g) ?? []).sort();

/** The same in any language, or in Spanish on purpose. */
const untranslated = [
  /lume-mark\.tsx/,
  / Lume$/,
  / WhatsApp$/,
  / ABC23$/,
  / ABCDE-23456$/,
  // The legal texts and the date they were reviewed.
  /src\/legal\//,
];

const shared = sentencesOf('packages/ui');
const panel = sentencesOf('apps/web');
// What the service says to people reaches the screen of the panel as it is.
const service = sentencesOf('apps/api', (call) => call === 'ConflictException');

const projects = {
  'packages/ui': [...shared.sentences],
  'apps/client-web': [...sentencesOf('apps/client-web').sentences],
  'apps/web': [...panel.sentences, ...service.sentences],
};

for (const [project, spoken] of Object.entries(projects)) {
  // Said in the shared part too: its dictionary is always there.
  const own = new Set(
    project === 'packages/ui' ? spoken : spoken.filter((text) => !shared.sentences.has(text)),
  );
  for (const language of ['pt', 'en']) {
    test(`${project} says everything in ${language}`, () => {
      const dictionary = read(project, language);
      const said = new Set(Object.keys(dictionary));
      assert.deepEqual(
        [...own].filter((text) => !said.has(text)),
        [],
        'sentences without a translation',
      );
      assert.deepEqual(
        [...said].filter((text) => !own.has(text)),
        [],
        'translations of something nobody says any more',
      );
      for (const [spanish, text] of Object.entries(dictionary)) {
        assert.deepEqual(blanks(text), blanks(spanish), `the blanks of: ${spanish}`);
        assert.equal(/^\s|\s$/.test(text), /^\s|\s$/.test(spanish), `the edges of: ${spanish}`);
        assert.ok(text.trim() && !/[\u2013\u2014]/.test(text), `no dashes: ${text}`);
      }
    });
  }
}

test('nothing on screen is out of reach of a dictionary', () => {
  const loose = ['packages/ui', 'apps/client-web', 'apps/web']
    .flatMap((project) => sentencesOf(project).loose)
    .concat(service.loose)
    .filter((text) => !untranslated.some((pattern) => pattern.test(text)));
  assert.deepEqual(loose, []);
});
