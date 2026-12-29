export interface Place {
  x: number;
  y: number;
}
interface Size {
  width: number;
  height: number;
}
interface Box extends Size {
  left: number;
  top: number;
}

/** How big one pixel of the customer's screen is here. */
export const scaleOf = (box: Size, picture: Size): number =>
  Math.min(box.width / picture.width, box.height / picture.height);

/**
 * Where a point of this window falls on the customer's screen, from 0 to 1.
 *
 * The picture keeps its proportions inside the video, so there may be bands
 * around it. Null outside the picture, or its nearest edge with `clamp`,
 * which is what a drag that leaves the picture needs.
 */
export function placeInPicture(
  box: Box,
  picture: Size,
  point: Place,
  clamp = false,
): Place | null {
  if (!picture.width || !picture.height || !box.width || !box.height) {
    return null;
  }
  const scale = scaleOf(box, picture);
  const width = picture.width * scale;
  const height = picture.height * scale;
  const x = (point.x - box.left - (box.width - width) / 2) / width;
  const y = (point.y - box.top - (box.height - height) / 2) / height;
  if (clamp) {
    const inside = (value: number) => Math.min(1, Math.max(0, value));
    return { x: inside(x), y: inside(y) };
  }
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

/** Pixels an ordinary wheel moves a page with each notch. */
const notchPixels = 100;
const notchLines = 3;
const notchLimit = 20;

/** Turning back starts from zero. */
const gather = (sum: number, more: number) => (sum * more < 0 ? more : sum + more);

/** Turns the stream of small movements of a wheel or a trackpad into notches. */
export class WheelNotches {
  private x = 0;
  private y = 0;

  add({
    deltaX,
    deltaY,
    deltaMode,
  }: {
    deltaX: number;
    deltaY: number;
    /** 0: pixels. 1: lines. 2: pages. */
    deltaMode: number;
  }): void {
    const unit = deltaMode === 1 ? notchLines : deltaMode === 2 ? 1 / 3 : notchPixels;
    this.x = gather(this.x, deltaX / unit);
    this.y = gather(this.y, deltaY / unit);
  }

  /** The whole notches gathered so far. What is left counts for the next ones. */
  take(): { dx: number; dy: number } | null {
    const whole = (value: number) =>
      Math.max(-notchLimit, Math.min(notchLimit, Math.trunc(value))) || 0;
    const dx = whole(this.x);
    const dy = whole(this.y);
    this.x = Math.abs(this.x - dx) >= 1 ? 0 : this.x - dx;
    this.y = Math.abs(this.y - dy) >= 1 ? 0 : this.y - dy;
    return dx || dy ? { dx, dy } : null;
  }
}
