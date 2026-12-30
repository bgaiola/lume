import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { keepDrawing } from '../../src/room/keep-drawing';

/** Draws when it is told to, and counts how many times it is given a stream. */
class FakeVideo {
  given = 0;
  private source: unknown = 'the stream';
  private waiting: (() => void) | null = null;
  play = vi.fn(async () => undefined);
  get srcObject(): unknown {
    return this.source;
  }
  set srcObject(source: unknown) {
    this.source = source;
    this.given += source === null ? 0 : 1;
  }
  requestVideoFrameCallback(callback: () => void): number {
    this.waiting = callback;
    return 1;
  }
  cancelVideoFrameCallback(): void {
    this.waiting = null;
  }
  draw(): void {
    const { waiting } = this;
    this.waiting = null;
    waiting?.();
  }
}

let video: FakeVideo;
let arriving: boolean;
let stop: () => void;
const page = { visibilityState: 'visible' };
const seconds = (count: number) => vi.advanceTimersByTime(count * 1_000);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', page);
  page.visibilityState = 'visible';
  arriving = true;
  video = new FakeVideo();
  stop = keepDrawing(video as unknown as HTMLVideoElement, () => arriving);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('a picture that stays still while others arrive is given the stream again', () => {
  video.draw();
  seconds(4);
  expect(video.given).toBe(0);
  seconds(1);
  expect(video.given).toBe(1);
  expect(video.srcObject).toBe('the stream');
  expect(video.play).toHaveBeenCalledTimes(1);
});

it('waits longer each time, whether it helped or not', () => {
  seconds(4);
  expect(video.given).toBe(1);
  video.draw();
  seconds(8);
  expect(video.given).toBe(1);
  seconds(1);
  expect(video.given).toBe(2);
  seconds(15);
  expect(video.given).toBe(2);
  seconds(1);
  expect(video.given).toBe(3);
});

it('a picture every second is a picture that moves', () => {
  for (let second = 0; second < 60; second += 1) {
    video.draw();
    seconds(1);
  }
  expect(video.given).toBe(0);
});

it('a screen on which nothing happens is left alone, and so is a page out of sight', () => {
  arriving = false;
  seconds(60);
  arriving = true;
  page.visibilityState = 'hidden';
  seconds(60);
  expect(video.given).toBe(0);
  // What it did not draw while hidden does not count once it is back.
  page.visibilityState = 'visible';
  seconds(3);
  expect(video.given).toBe(0);
});

it('stops with the room, and does nothing where a browser cannot tell what it draws', () => {
  stop();
  seconds(60);
  const old = { play: vi.fn() };
  const none = keepDrawing(old as unknown as HTMLVideoElement, () => true);
  seconds(60);
  none();
  expect(video.given).toBe(0);
  expect(old.play).not.toHaveBeenCalled();
});
