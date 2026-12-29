import { scratchFile, type ScratchFile } from '@lume/ui';
import { Observable } from '@lume/webrtc';

/**
 * Plays in every player, but its picture has to keep one size. When the size
 * changes, a new file continues where this one ends.
 */
const oneSize = ['video/mp4;codecs=avc1.640033', 'video/mp4;codecs=avc1', 'video/mp4'];
/** One file whatever happens to the size, for a phone's camera on a slow network. */
const anySize = ['video/mp4;codecs=avc3.640033', 'video/webm;codecs=vp9', 'video/webm'];
const bitsPerSecond = 3_500_000;
const pieceMs = 1_000;
/** A window being dragged to another size goes through many. Wait for the last one. */
const settledMs = 600;
/** More than any browser needs to hand over the last piece. */
const endingMs = 5_000;

export interface RecordingState {
  status: 'idle' | 'recording' | 'paused' | 'saving';
  seconds: number;
  bytes: number;
}

type RecordingEvents = {
  saved: { file: Blob; extension: 'mp4' | 'webm'; part: number };
  /** `cut`: this computer could not go on. `kept`: there is something of it. */
  over: { cut: boolean; kept: boolean };
};

export const canRecord = (): boolean => typeof MediaRecorder !== 'undefined';

const firstSupported = (types: readonly string[]) =>
  types.find((type) => MediaRecorder.isTypeSupported(type));

/** A track of which only some pictures go through. */
interface Sieve {
  track: MediaStreamTrack;
  close(): void;
}

interface Part {
  recorder: MediaRecorder;
  sieve: Sieve | null;
  /** The browser has handed over the last piece. */
  over: Promise<unknown>;
  file: ScratchFile;
  written: Promise<void>;
  bytes: number;
}

/**
 * The picture, on video, in the technician's computer. It goes to disk as it
 * is recorded, so its length does not depend on the memory available.
 */
export class Recording extends Observable<RecordingState, RecordingEvents> {
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private types: readonly string[] = [];
  private part: Part | null = null;
  private parts = 0;
  private size = '';
  private clock: ReturnType<typeof setInterval> | undefined;
  private settling: ReturnType<typeof setTimeout> | undefined;
  /** Milliseconds recorded before the last pause, and when recording went on. */
  private before = 0;
  private since = 0;
  private work: Promise<void> = Promise.resolve();
  private cut = false;
  private kept = false;
  private readonly files: ScratchFile[] = [];

  constructor() {
    super({ status: 'idle', seconds: 0, bytes: 0 });
  }

  /** `video` shows the same stream. */
  start(stream: MediaStream, video: HTMLVideoElement, sizeVaries: boolean): void {
    if (this.getState().status !== 'idle') {
      return;
    }
    this.stream = new MediaStream(stream.getVideoTracks());
    this.video = video;
    this.types = sizeVaries ? [...anySize, ...oneSize] : [...oneSize, ...anySize];
    this.parts = 0;
    this.cut = false;
    this.kept = false;
    this.before = 0;
    this.since = performance.now();
    this.update({ status: 'recording', seconds: 0, bytes: 0 });
    video.addEventListener('resize', this.onResize);
    this.clock = setInterval(() => this.tick(), 500);
    this.enqueue(() => this.begin());
  }

  pause(): void {
    if (this.getState().status === 'recording') {
      this.before += performance.now() - this.since;
      this.update({ status: 'paused' });
      if (this.part?.recorder.state === 'recording') {
        this.part.recorder.pause();
      }
    }
  }

  resume(): void {
    if (this.getState().status === 'paused') {
      this.since = performance.now();
      this.update({ status: 'recording' });
      if (this.part?.recorder.state === 'paused') {
        this.part.recorder.resume();
      }
    }
  }

  stop(): void {
    const { status } = this.getState();
    if (status !== 'recording' && status !== 'paused') {
      return;
    }
    clearInterval(this.clock);
    clearTimeout(this.settling);
    this.video?.removeEventListener('resize', this.onResize);
    this.update({ status: 'saving' });
    this.enqueue(async () => {
      try {
        await this.end();
      } finally {
        this.stream = null;
        this.video = null;
        this.update({ status: 'idle' });
        this.emit('over', { cut: this.cut, kept: this.kept });
      }
    });
  }

  /** Resolves once everything asked for so far has been done. */
  settled(): Promise<void> {
    return this.work;
  }

  /** Nobody is going to save these recordings again. */
  discard(): void {
    for (const file of this.files.splice(0)) {
      void file.discard();
    }
  }

  /** What has been recorded until now is kept. */
  private giveUp(): void {
    const { status } = this.getState();
    this.cut ||= status === 'recording' || status === 'paused';
    this.stop();
  }

  private readonly onResize = (): void => {
    const size = this.currentSize();
    if (size === this.size) {
      return;
    }
    this.size = size;
    if (this.part && !this.part.sieve && isOneSize(this.part.recorder.mimeType)) {
      this.onOtherSize();
    }
  };

  /** From here on this file could not be played. It ends at once, and another one goes on. */
  private readonly onOtherSize = (): void => {
    const { part } = this;
    if (!part) {
      return;
    }
    clearTimeout(this.settling);
    if (part.recorder.state !== 'inactive') {
      part.recorder.stop();
    }
    this.settling = setTimeout(() => {
      this.enqueue(async () => {
        await this.end();
        await this.begin();
      });
    }, settledMs);
  };

  private currentSize(): string {
    return this.video ? `${this.video.videoWidth}x${this.video.videoHeight}` : '';
  }

  private tick(): void {
    const running = this.getState().status === 'recording' ? performance.now() - this.since : 0;
    const seconds = Math.floor((this.before + running) / 1000);
    if (seconds !== this.getState().seconds) {
      this.update({ seconds });
    }
  }

  private enqueue(step: () => Promise<void>): void {
    this.work = this.work.then(step).catch(() => this.giveUp());
  }

  private async begin(): Promise<void> {
    const { stream } = this;
    const { status } = this.getState();
    if (!stream || (status !== 'recording' && status !== 'paused')) {
      return;
    }
    const file = await scratchFile();
    this.files.push(file);
    const mimeType = firstSupported(this.types);
    const [track] = stream.getVideoTracks();
    const sieve = track && mimeType && isOneSize(mimeType) ? sift(track, this.onOtherSize) : null;
    const recorder = new MediaRecorder(sieve ? new MediaStream([sieve.track]) : stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: bitsPerSecond,
    });
    const over = new Promise((resolve) =>
      recorder.addEventListener('stop', resolve, { once: true }),
    );
    const part: Part = { recorder, sieve, over, file, written: Promise.resolve(), bytes: 0 };
    recorder.ondataavailable = ({ data }) => {
      if (data.size === 0) {
        return;
      }
      part.bytes += data.size;
      this.update({ bytes: this.getState().bytes + data.size });
      // A full disk ends the recording with all that there is of it.
      part.written = part.written.then(() => file.write(data)).catch(() => this.giveUp());
    };
    recorder.onerror = () => this.giveUp();
    recorder.start(pieceMs);
    this.part = part;
    this.parts += 1;
    this.size = this.currentSize();
    if (this.getState().status === 'paused') {
      recorder.pause();
    }
  }

  private async end(): Promise<void> {
    const { part } = this;
    if (!part) {
      return;
    }
    this.part = null;
    const { recorder, sieve, over, file } = part;
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await Promise.race([over, new Promise((resolve) => setTimeout(resolve, endingMs))]);
    sieve?.close();
    await part.written;
    if (part.bytes === 0) {
      await file.discard();
      return;
    }
    this.kept = true;
    this.emit('saved', {
      file: await file.finish(),
      extension: recorder.mimeType.includes('mp4') ? 'mp4' : 'webm',
      part: this.parts,
    });
  }
}

const isOneSize = (type: string) => /mp4/.test(type) && !/avc3|vp9|vp09|av01/.test(type);

/** Only in Chrome and Edge, so TypeScript does not know them. */
interface PictureByPicture {
  MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
    readable: ReadableStream<VideoFrame>;
  };
  MediaStreamTrackGenerator?: new (init: { kind: 'video' }) => MediaStreamTrack & {
    writable: WritableStream<VideoFrame>;
  };
}

/**
 * Lets through the pictures that have the size of the first one, and tells
 * each time that the size changes. An element on the page hears of it later,
 * when the recorder may already have put the new ones in the file.
 */
function sift(track: MediaStreamTrack, onOtherSize: () => void): Sieve | null {
  const { MediaStreamTrackProcessor, MediaStreamTrackGenerator } = globalThis as PictureByPicture;
  if (!MediaStreamTrackProcessor || !MediaStreamTrackGenerator) {
    return null;
  }
  let close = (): void => undefined;
  let first = '';
  let last = '';
  const sieve = new TransformStream<VideoFrame, VideoFrame>({
    start(controller) {
      close = () => controller.terminate();
    },
    transform(picture, controller) {
      const size = `${picture.displayWidth}x${picture.displayHeight}`;
      first ||= size;
      if (size === first) {
        controller.enqueue(picture);
      } else {
        picture.close();
      }
      if (last && size !== last) {
        onOtherSize();
      }
      last = size;
    },
  });
  const sifted = new MediaStreamTrackGenerator({ kind: 'video' });
  void new MediaStreamTrackProcessor({ track }).readable
    .pipeThrough(sieve)
    .pipeTo(sifted.writable)
    .catch(() => undefined);
  return { track: sifted, close: () => close() };
}
