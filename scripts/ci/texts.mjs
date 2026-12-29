/**
 * Every sentence of the interface, taken from the code: whatever goes through
 * `t`, `rich` or `later`, and what the API says to people when something is in
 * the way of what they asked for.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

export const root = fileURLToPath(new URL('../../', import.meta.url));

const spoken = new Set(['t', 'rich', 'later']);
/** Attributes that somebody reads, or hears. */
const read = new Set(['alt', 'aria-label', 'placeholder', 'title']);

function* sources(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      yield* sources(file);
    } else if (/\.tsx?$/.test(entry.name)) {
      yield file;
    }
  }
}

const parse = (file) =>
  ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

/**
 * @param {string} project A folder of the repository.
 * @param {(call: string) => boolean} [speaks] Whether what is said to this function is for people.
 */
export function sentencesOf(project, speaks = (name) => spoken.has(name)) {
  /** @type {Set<string>} */
  const sentences = new Set();
  /** Text that no dictionary can reach, with its place. */
  const loose = [];
  for (const file of sources(path.join(root, project, 'src'))) {
    const source = parse(file);
    const place = (node) =>
      `${path.relative(root, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    const collect = (node) => {
      if (ts.isStringLiteralLike(node)) {
        sentences.add(node.text);
      } else if (ts.isConditionalExpression(node)) {
        collect(node.whenTrue);
        collect(node.whenFalse);
      } else if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) {
        // A name stands for something that went through `later`. Anything else was put together here.
        loose.push(`${place(node)} ${node.getText()}`);
      }
    };
    const visit = (node) => {
      const called =
        ts.isCallExpression(node) || ts.isNewExpression(node) ? node.expression : undefined;
      if (called && ts.isIdentifier(called) && speaks(called.text) && node.arguments?.[0]) {
        collect(node.arguments[0]);
      }
      if (ts.isJsxText(node) && /\p{L}/u.test(node.text)) {
        loose.push(`${place(node)} ${node.text.trim()}`);
      }
      if (
        ts.isJsxAttribute(node) &&
        read.has(node.name.getText()) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer)
      ) {
        loose.push(`${place(node)} ${node.initializer.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { sentences, loose };
}
