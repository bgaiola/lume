import { expect, it } from 'vitest';

import { limitsIn, readKept, within } from '../../src/room/side-panel';

it('finds the panel as it was left', () => {
  expect(readKept('{"width":30,"hidden":true}')).toEqual({ width: 30, hidden: true });
  expect(readKept('{"width":null,"hidden":false}')).toEqual({ width: null, hidden: false });
});

it('starts as usual when there is nothing of use kept', () => {
  for (const text of [null, '', 'null', '[]', '{', '{"width":"wide","hidden":"no"}']) {
    expect(readKept(text), String(text)).toEqual({ width: null, hidden: false });
  }
});

it('leaves room for the picture, and for what the panel says', () => {
  expect(within(70, limitsIn(120))).toBe(48);
  expect(within(70, limitsIn(64))).toBeCloseTo(38.4);
  expect(within(5, limitsIn(120))).toBe(18);
  // A window with room for neither.
  expect(within(30, limitsIn(20))).toBe(18);
});
