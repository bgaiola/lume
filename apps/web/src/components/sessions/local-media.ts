export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function snapshot(video: HTMLVideoElement, rejectBlank = false) {
  if (video.readyState < 2 || !video.videoWidth) {
    throw new Error('No hay imagen.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se puede leer la imagen.');
  }
  ctx.drawImage(video, 0, 0);
  if (rejectBlank) {
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    // The desktop client masks the selected window while another app has focus.
    if (!pixels.some((value, index) => index % 4 !== 3 && value > 8)) {
      return null;
    }
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('No se puede guardar la imagen.'))),
      'image/png',
    ),
  );
}

export function recordVideo(stream: MediaStream, onFinish: (file: Blob | null) => void) {
  const type = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
  const recorder = new MediaRecorder(
    new MediaStream(stream.getVideoTracks()),
    type ? { mimeType: type, videoBitsPerSecond: 2_000_000 } : undefined,
  );
  const chunks: Blob[] = [];
  let bytes = 0;
  const stop = () => {
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  };
  recorder.ondataavailable = (e) => {
    if (e.data.size) {
      chunks.push(e.data);
      bytes += e.data.size;
    }
    if (bytes >= 128 * 1024 * 1024) {
      stop();
    }
  };
  recorder.onstop = () => {
    clearTimeout(timer);
    onFinish(chunks.length ? new Blob(chunks, { type: recorder.mimeType }) : null);
  };
  recorder.onerror = stop;
  recorder.start(1000);
  const timer = window.setTimeout(stop, 30 * 60_000);
  return stop;
}
