/** The picture on screen right now, at its full size. Null when there is none yet. */
export async function capture(video: HTMLVideoElement): Promise<Blob | null> {
  if (!video.videoWidth || !video.videoHeight) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  // In memory, because all of it is read next. From any other, Safari 27 gives nothing.
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return null;
  }
  context.drawImage(video, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** `Lume ABCDE 2027-01-15 09.41.07.png`. In order when sorted by name, and valid everywhere. */
export function takeName(code: string, extension: string, at = new Date(), part = 1): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join('-');
  const time = [pad(at.getHours()), pad(at.getMinutes()), pad(at.getSeconds())].join('.');
  return `Lume ${code} ${day} ${time}${part > 1 ? ` (${part})` : ''}.${extension}`;
}
