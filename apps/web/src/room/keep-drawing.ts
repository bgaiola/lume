/** In seconds. More than the slowest computer needs to draw one of the pictures that arrive. */
const patience = 4;

/**
 * Safari can stay on one picture while the next ones arrive, and a call to the
 * phone leaves it paused. Given the same stream again, it goes on. Every time
 * it waits twice as long, because a flicker for nothing would be worse.
 */
export function keepDrawing(video: HTMLVideoElement, arriving: () => boolean): () => void {
  if (typeof video.requestVideoFrameCallback !== 'function') {
    return () => undefined;
  }
  let drawn = false;
  let still = 0;
  let limit = patience;
  const note = (): void => {
    drawn = true;
    request = video.requestVideoFrameCallback(note);
  };
  let request = video.requestVideoFrameCallback(note);
  const timer = setInterval(() => {
    // Nobody draws for a page that is out of sight.
    const waiting = !drawn && arriving() && document.visibilityState === 'visible';
    still = waiting ? still + 1 : 0;
    drawn = false;
    if (still === limit) {
      still = 0;
      limit *= 2;
      const { srcObject } = video;
      video.srcObject = null;
      video.srcObject = srcObject;
      void video.play().catch(() => undefined);
    }
  }, 1_000);
  return () => {
    clearInterval(timer);
    video.cancelVideoFrameCallback(request);
  };
}
