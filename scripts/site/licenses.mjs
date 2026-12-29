import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Licences that let us ship the work of others inside a closed product, as long
 * as theirs goes with it. Any other one stops the build until somebody reads it.
 */
const accepted = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'OFL-1.1',
  'Unlicense',
]);

/** The folder of the package a module comes from. Null for our own. */
function homeOf(id) {
  const file = id.replace(/^\0/, '').split('?')[0];
  const at = file.lastIndexOf('/node_modules/');
  if (at < 0) {
    return null;
  }
  const [scope, name] = file.slice(at + '/node_modules/'.length).split('/');
  return path.join(
    file.slice(0, at),
    'node_modules',
    scope.startsWith('@') ? `${scope}/${name}` : scope,
  );
}

/** @param {string} home */
export function describePackage(home) {
  const { name, version, license, author, homepage } = JSON.parse(
    readFileSync(path.join(home, 'package.json'), 'utf8'),
  );
  const texts = readdirSync(home)
    .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
    .sort()
    .map((file) => readFileSync(path.join(home, file), 'utf8').trim());
  const maker = typeof author === 'string' ? author : author?.name;
  return {
    title: `${name} ${version}`,
    license,
    home: homepage,
    text: texts.join('\n\n') || `Copyright (c) ${maker ?? `the authors of ${name}`}. ${license}`,
  };
}

/** @param {{ title: string, license?: string, home?: string, text: string }[]} parts */
export function writeNotice(parts) {
  const line = '='.repeat(78);
  return [
    'Lume lleva dentro estos componentes de otros autores. Cada uno conserva su licencia.',
    'Lume includes these components by other authors. Each one keeps its own licence.',
    ...parts
      .sort((a, b) => a.title.localeCompare(b.title, 'en'))
      .map(({ title, license, home, text }) =>
        [line, title, license, home, '', text].filter((part) => part !== undefined).join('\n'),
      ),
    '',
  ].join('\n\n');
}

const inter = new URL('../../packages/shared/styles/fonts/OFL.txt', import.meta.url);

/**
 * Writes next to a page the licence of everything by others that goes inside it.
 *
 * @returns {import('vite').Plugin}
 */
export function licenses() {
  let root;
  return {
    name: 'lume-licenses',
    apply: 'build',
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_, bundle) {
      const homes = new Set(
        Object.values(bundle)
          .flatMap((piece) => (piece.type === 'chunk' ? Object.entries(piece.modules) : []))
          .filter(([, { renderedLength }]) => renderedLength > 0)
          .map(([id]) => homeOf(id))
          .filter(Boolean),
      );
      const parts = [
        ...[...homes].map(describePackage),
        // The styles and the letters are not modules, but they go inside too.
        describePackage(path.join(root, 'node_modules/tailwindcss')),
        {
          title: 'Inter',
          license: 'OFL-1.1',
          home: 'https://rsms.me/inter/',
          text: readFileSync(inter, 'utf8').trim(),
        },
      ];
      const unread = parts.filter(({ license }) => !accepted.has(license ?? ''));
      if (unread.length > 0) {
        const list = unread.map(({ title, license }) => `${title} (${license})`).join(', ');
        this.error(`Read these licences before shipping them: ${list}`);
      }
      this.emitFile({ type: 'asset', fileName: 'licencias.txt', source: writeNotice(parts) });
    },
  };
}
