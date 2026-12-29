import { typedTextLimit } from '@lume/protocol';

/** More than this takes too long to be written key by key, and to be stopped. */
export const typedAtOnce = 20_000;

/** As much as fits in each message, and never half of a letter that takes two places. */
export function typedPieces(text: string, limit = typedTextLimit): string[] {
  const pieces: string[] = [];
  for (let at = 0; at < text.length; ) {
    const cut = at + limit;
    const end = /^[\uDC00-\uDFFF]/.test(text.slice(cut, cut + 1)) ? cut - 1 : cut;
    pieces.push(text.slice(at, end));
    at = end;
  }
  return pieces;
}
