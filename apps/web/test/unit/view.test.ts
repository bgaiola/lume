import { expect, it } from 'vitest';

import { takeName } from '../../src/room/capture';
import { actualSizeZoom, edgePan, panBy, wholePicture, zoomAt } from '../../src/room/view';

const stage = { width: 1000, height: 500 };

it('zooms around the point under the fingers', () => {
  const view = zoomAt(wholePicture, stage, { x: 250, y: 100 }, 2);
  expect(view).toEqual({ zoom: 2, x: -250, y: -100 });
  // What was at (250, 100) is still there: offset + local * zoom.
  expect(view.x + 250 * view.zoom).toBe(250);
});

it('never shows anything beyond the picture', () => {
  const view = zoomAt(wholePicture, stage, { x: 0, y: 0 }, 2);
  expect(panBy(view, stage, 500, 500)).toEqual({ zoom: 2, x: 0, y: 0 });
  expect(panBy(view, stage, -5000, -5000)).toEqual({ zoom: 2, x: -1000, y: -500 });
  expect(zoomAt(view, stage, { x: 10, y: 10 }, 0.1)).toEqual(wholePicture);
});

it('finds the zoom that shows every pixel, and never goes below the whole picture', () => {
  expect(actualSizeZoom(stage, { width: 2000, height: 1000 }, 1)).toBe(2);
  expect(actualSizeZoom(stage, { width: 2000, height: 1000 }, 2)).toBe(1);
  expect(actualSizeZoom(stage, { width: 400, height: 200 }, 1)).toBe(1);
  expect(actualSizeZoom(stage, { width: 0, height: 0 }, 1)).toBe(1);
});

it('moves towards the edge the pointer is next to, and stays still elsewhere', () => {
  expect(edgePan(stage, { x: 500, y: 250 })).toEqual({ dx: 0, dy: 0 });
  expect(edgePan(stage, { x: 0, y: 250 })).toEqual({ dx: 14, dy: 0 });
  expect(edgePan(stage, { x: 1000, y: 490 })).toEqual({ dx: -14, dy: -11 });
});

it('names what is saved so that it sorts by date', () => {
  const at = new Date(2027, 0, 5, 9, 4, 7);
  expect(takeName('ABCDE', 'png', at)).toBe('Lume ABCDE 2027-01-05 09.04.07.png');
  expect(takeName('ABCDE', 'mp4', at, 2)).toBe('Lume ABCDE 2027-01-05 09.04.07 (2).mp4');
});
