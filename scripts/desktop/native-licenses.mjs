// Writes the licences of what the application brings from others besides its page: the crates of the
// engine and of the window, Rust, and what comes inside them.
//
//   node scripts/desktop/native-licenses.mjs <folder> [target]
//
// It leaves licencias-nativas.txt in the folder. Without a target it is the computer where it runs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { writeNotice } from '../site/licenses.mjs';

const rust = fileURLToPath(new URL('../../apps/desktop/src-tauri/', import.meta.url));

/**
 * Licences that let us ship the work of others inside a closed product, with the ones that are easier to
 * follow first, and the names that their files have. Any other one stops the build until somebody reads it.
 */
const accepted = new Map([
  ['MIT', /mit/i],
  ['ISC', /isc/i],
  ['0BSD', /0bsd/i],
  ['BSD-2-Clause', /bsd/i],
  ['BSD-3-Clause', /bsd/i],
  ['Zlib', /zlib/i],
  ['BSL-1.0', /boost|bsl/i],
  ['Unicode-3.0', /unicode/i],
  ['CC0-1.0', /cc0/i],
  ['Unlicense', /unlicense/i],
  ['Apache-2.0', /apache/i],
  ['MPL-2.0', /mpl/i],
  ['OFL-1.1', /ofl/i],
  ['IJG', /ijg/i],
]);
const order = [...accepted.keys()];

/**
 * The licences to follow out of an expression such as `(MIT OR Apache-2.0) AND IJG`. Of several
 * alternatives, the easiest one. Null when none of them is accepted.
 *
 * @param {string} expression
 * @returns {string[] | null}
 */
export function choose(expression) {
  // Before there was a standard, the alternatives were separated with a bar.
  const words = expression.replaceAll('/', ' OR ').match(/[()]|[^\s()]+/g) ?? [];
  const comes = (word) => words[0] === word && Boolean(words.shift());
  const worst = (names) => Math.max(...names.map((name) => order.indexOf(name)));

  function alternatives() {
    const found = [together()];
    while (comes('OR')) found.push(together());
    return found.filter(Boolean).sort((a, b) => worst(a) - worst(b))[0] ?? null;
  }
  function together() {
    const found = [one()];
    while (comes('AND')) found.push(one());
    return found.includes(null) ? null : [...new Set(found.flat())];
  }
  function one() {
    if (comes('(')) {
      const inside = alternatives();
      if (!comes(')')) wrong();
      return inside;
    }
    const name = words.shift();
    if (!/^[\w.+-]+$/.test(name ?? '') || ['AND', 'OR', 'WITH'].includes(name)) wrong();
    // An exception only allows more.
    if (comes('WITH') && !words.shift()) wrong();
    return accepted.has(name) ? [name] : null;
  }
  function wrong() {
    throw new Error(`This is not a licence: ${expression || 'nothing'}`);
  }

  const chosen = alternatives();
  return words.length > 0 ? wrong() : chosen;
}

/** Where Rust is running. */
export function thisComputer() {
  const about = execFileSync('rustc', ['--version', '--verbose'], { cwd: rust, encoding: 'utf8' });
  return /^host: (.+)$/m.exec(about)[1];
}

/** The version that builds the program. */
export function compiler() {
  const channel = /^channel = "(.+)"$/m;
  return channel.exec(readFileSync(join(rust, 'rust-toolchain.toml'), 'utf8'))[1];
}

/** What cargo says of each package that goes inside the program for a target, ours included. */
export function crates(target) {
  const main = target.includes('linux') ? 'lume-window-helper' : 'lume-desktop';
  const about = ['metadata', '--format-version=1', '--locked', `--filter-platform=${target}`];
  const { packages, resolve } = JSON.parse(
    execFileSync('cargo', about, { cwd: rust, encoding: 'utf8', maxBuffer: 2 ** 27 }),
  );
  const known = new Map(packages.map((crate) => [crate.id, crate]));
  const needs = new Map(
    resolve.nodes.map(({ id, deps }) => [
      id,
      // Neither the ones that build it nor the ones that test it.
      deps.filter(({ dep_kinds }) => dep_kinds.some(({ kind }) => kind === null)),
    ]),
  );
  const found = new Set([packages.find(({ name }) => name === main).id]);
  for (const id of found) needs.get(id).forEach(({ pkg }) => found.add(pkg));
  return [...found].map((id) => known.get(id));
}

/** The licence of a crate, with the text it brings for the ones that were chosen. */
function describe({ name, version, license, manifest_path }) {
  const chosen = choose(license ?? '');
  const isChosen = (file) => {
    const about = order.filter((other) => accepted.get(other).test(file));
    return about.length === 0 || about.some((other) => chosen?.includes(other));
  };
  const home = dirname(manifest_path);
  const texts = readdirSync(home, { withFileTypes: true })
    .filter((file) => file.isFile() && !file.name.endsWith('.spdx'))
    .map((file) => file.name)
    .filter((file) => /^(licen[cs]e|copying|notice|unlicense)/i.test(file) && isChosen(file))
    .sort()
    .map((file) => readFileSync(join(home, file), 'utf8').trim());
  return {
    title: `${name} ${version}`,
    license: chosen?.join(' AND '),
    // There is its source code, which some of them ask to tell.
    home: `https://crates.io/crates/${name}/${version}`,
    text: texts.join('\n\n'),
  };
}

const starts = {
  MIT: 'Permission is hereby granted',
  'BSD-3-Clause': 'Redistribution and use',
  'BSL-1.0': 'Boost Software License',
  'MPL-2.0': 'Mozilla Public License',
};
const jpeg =
  'This software is based in part on the work of the Independent JPEG Group.\n' +
  'Este programa se basa en parte en el trabajo del Independent JPEG Group.';

/** Everything that goes inside the program for a target, with its licence. */
export function nativeParts(target) {
  const others = crates(target).filter(({ source }) => source !== null);
  const unread = others.filter(({ license }) => !choose(license ?? ''));
  if (unread.length > 0) {
    const list = unread.map(({ name, license }) => `${name} (${license})`).join(', ');
    throw new Error(`Read these licences before shipping them: ${list}`);
  }
  const parts = others.map(describe);

  // Some crates only say which licence they have, and its text is the same as in the others.
  const written = (license, maker) => {
    const start = starts[license];
    const model = parts.find((part) => part.license === license && part.text.includes(start));
    if (!model) throw new Error(`There is no text for ${license}, the licence of ${maker}`);
    return `Copyright (c) ${maker}\n\n${model.text.slice(model.text.indexOf(start))}`;
  };
  for (const [at, part] of parts.entries()) {
    const { name, authors } = others[at];
    part.text ||= written(part.license, authors.join(', ') || `the authors of ${name}`);
    if (part.license.includes('IJG')) part.text = `${jpeg}\n\n${part.text}`;
  }

  parts.push({
    title: `Rust ${compiler()}`,
    license: 'MIT',
    home: 'https://www.rust-lang.org',
    text: written('MIT', 'The Rust Project Contributors'),
  });
  if (target.includes('musl')) {
    parts.push({
      title: 'musl',
      license: 'MIT',
      home: 'https://musl.libc.org',
      text: written('MIT', '2005-2020 Rich Felker, et al.'),
    });
  }
  if (target.includes('windows')) {
    parts.push({
      title: 'Microsoft Edge WebView2 loader',
      license: 'BSD-3-Clause',
      home: 'https://developer.microsoft.com/microsoft-edge/webview2/',
      text: readFileSync(new URL('./webview2-license.txt', import.meta.url), 'utf8').trim(),
    });
  }
  return parts;
}

if (import.meta.url === pathToFileURL(argv[1]).href) {
  const folder = argv[2];
  const parts = nativeParts(argv[3] ?? env.TAURI_ENV_TARGET_TRIPLE ?? thisComputer());
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'licencias-nativas.txt'), writeNotice(parts));
}
