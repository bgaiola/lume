import { expect, it } from 'vitest';

import { placeInPicture, WheelNotches } from '../../src/room/picture';

const box = { left: 100, top: 50, width: 800, height: 600 };
const wide = { width: 1600, height: 900 }; // Bands of 75 pixels above and below.

it('discounts the bands around the picture', () => {
  expect(placeInPicture(box, wide, { x: 100, y: 125 })).toEqual({ x: 0, y: 0 });
  expect(placeInPicture(box, wide, { x: 500, y: 350 })).toEqual({ x: 0.5, y: 0.5 });
  expect(placeInPicture(box, wide, { x: 900, y: 575 })).toEqual({ x: 1, y: 1 });
  expect(placeInPicture(box, wide, { x: 500, y: 80 })).toBeNull();
});

it('follows a drag that leaves the picture along its edge', () => {
  expect(placeInPicture(box, wide, { x: 2000, y: 80 }, true)).toEqual({ x: 1, y: 0 });
});

it('has no place for anything while there is no picture', () => {
  expect(placeInPicture(box, { width: 0, height: 0 }, { x: 500, y: 350 })).toBeNull();
});

it('turns pixels, lines and pages into notches, without losing small movements', () => {
  const wheel = new WheelNotches();
  wheel.add({ deltaX: 0, deltaY: 100, deltaMode: 0 });
  expect(wheel.take()).toEqual({ dx: 0, dy: 1 });
  for (let i = 0; i < 9; i++) {
    wheel.add({ deltaX: 0, deltaY: -12, deltaMode: 0 });
  }
  expect(wheel.take()).toEqual({ dx: 0, dy: -1 });
  wheel.add({ deltaX: 0, deltaY: 3, deltaMode: 1 });
  expect(wheel.take()?.dy).toBe(1);
  wheel.add({ deltaX: 0, deltaY: 1, deltaMode: 2 });
  expect(wheel.take()?.dy).toBe(3);
  expect(wheel.take()).toBeNull();
});

it('does not go on scrolling after an enormous movement', () => {
  const wheel = new WheelNotches();
  wheel.add({ deltaX: 0, deltaY: 1_000_000, deltaMode: 0 });
  expect(wheel.take()).toEqual({ dx: 0, dy: 20 });
  expect(wheel.take()).toBeNull();
});
