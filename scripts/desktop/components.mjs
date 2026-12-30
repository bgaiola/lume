// Writes what an installer has inside, in the format of CycloneDX, for whoever has to look for a flaw in it.
//
//   node scripts/desktop/components.mjs <file> <target> [version of Electron] [version of Chromium]
//
// The page has to be built before. It fails when something is missing that has to be there.
import { readFileSync, writeFileSync } from 'node:fs';
import { argv } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { choose, compiler, crates } from './native-licenses.mjs';

const page = new URL('../../apps/desktop/dist/licencias.txt', import.meta.url);
const under = (license) => ({ licenses: [{ expression: license }] });

/** A crate. The ones of Lume are not published anywhere. */
const fromCargo = ({ name, version, license, source }) => ({
  type: 'library',
  name,
  version,
  ...(source && {
    purl: `pkg:cargo/${name}@${version}`,
    ...under(choose(license).join(' AND ')),
  }),
});

/** The packages of the page, out of the list of licences that its build leaves. */
export function fromPage(text) {
  const parts = text.split(/^={78}\n/m).slice(1);
  return parts.map((part) => {
    const [title, license] = part.split('\n');
    const [, name, version] = /^(\S+) (\d\S*)$/.exec(title) ?? [];
    return {
      type: name ? 'library' : 'data',
      name: name ?? title,
      ...(name && { version, purl: `pkg:npm/${name.replace('@', '%40')}@${version}` }),
      ...under(license),
    };
  });
}

/** What the window for Linux brings, by the names that the lists of known flaws give them. */
const browser = (electron, chromium) => [
  {
    type: 'framework',
    name: 'electron',
    version: electron,
    purl: `pkg:npm/electron@${electron}`,
    ...under('MIT'),
  },
  {
    type: 'framework',
    name: 'chromium',
    version: chromium,
    cpe: `cpe:2.3:a:google:chrome:${chromium}:*:*:*:*:*:*:*`,
    ...under('BSD-3-Clause'),
  },
];

export function describe(target, text, electron, chromium) {
  const own = crates(target);
  const { version } = own.find(({ name }) => name === 'lume-engine');
  const components = [
    ...own.map(fromCargo),
    { type: 'platform', name: 'rust', version: compiler(), ...under('MIT OR Apache-2.0') },
    ...fromPage(text),
    ...(electron ? browser(electron, chromium) : []),
  ];
  const window = target.includes('linux') ? ['x11rb', 'electron', 'chromium'] : ['tauri', 'wry'];
  const missing = ['lume-engine', 'jpeg-encoder', 'react', 'zod', ...window].filter(
    (name) => !components.some((component) => component.name === name && component.version),
  );
  if (missing.length > 0) throw new Error(`The list of components lacks ${missing.join(', ')}`);
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        name: 'Lume',
        version,
        supplier: { name: 'Ardis Software, S.L.', url: ['https://lumeapp.es'] },
      },
      properties: [{ name: 'lume:target', value: target }],
    },
    components,
  };
}

if (import.meta.url === pathToFileURL(argv[1]).href) {
  const [file, target, ...versions] = argv.slice(2);
  const list = describe(target, readFileSync(fileURLToPath(page), 'utf8'), ...versions);
  writeFileSync(file, `${JSON.stringify(list, null, 1)}\n`);
  console.log(`${list.components.length} components in ${file}`);
}
