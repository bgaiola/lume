import { typedTextLimit } from '@lume/protocol';
import { expect, it } from 'vitest';

import { typedPieces } from '../../src/room/typed-text';

it('writes a long text in pieces, without breaking a letter in two', () => {
  expect(typedPieces('')).toEqual([]);
  expect(typedPieces('abc', 2)).toEqual(['ab', 'c']);
  expect(typedPieces('abcd', 2)).toEqual(['ab', 'cd']);
  const flags = 'a\u{1F1EA}\u{1F1F8}b';
  const pieces = typedPieces(flags, 2);
  expect(pieces.join('')).toBe(flags);
  expect(pieces.every((piece) => piece.isWellFormed())).toBe(true);
  const long = 'ñ'.repeat(typedTextLimit * 2 + 1);
  expect(typedPieces(long).map(({ length }) => length)).toEqual([
    typedTextLimit,
    typedTextLimit,
    1,
  ]);
});
