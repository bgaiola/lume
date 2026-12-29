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

export interface RecordingState {
  status: 'idle' | 'recording' | 'paused' | 'saving';
  seconds: number;
  bytes: number;
}

type RecordingEvents = {
  saved: { file: Blob; extension: 'mp4' | 'webm'; part: number };
  failed: undefined;
};

export const canRecord = (): boolean => typeof MediaRecorder !== 'undefined';

const firstSupported = (types: readonly string[]) =>
  types.find((type) => MediaRecorder.isTypeSupported(type));

interface Part {
  recorder: MediaRecorder;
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

  constructor() {
    super({ status: 'idle', seconds: 0, bytes: 0 });
  }

  /** `video` shows the same stream, and tells when its picture changes size. */
  start(stream: MediaStream, video: HTMLVideoElement, sizeVaries: boolean): void {
    if (this.getState().status !== 'idle') {
      return;
    }
    this.stream = new MediaStream(stream.getVideoTracks());
    this.video = video;
    this.types = sizeVaries ? [...anySize, ...oneSize] : [...oneSize, ...anySize];
    this.parts = 0;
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
      await this.end();
      this.stream = null;
      this.video = null;
      this.update({ status: 'idle' });
    });
  }

  /** Resolves once everything asked for so far has been done. */
  settled(): Promise<void> {
    return this.work;
  }

  private readonly onResize = (): void => {
    const size = this.currentSize();
    const { part } = this;
    if (!part || size === this.size || !isOneSize(part.recorder.mimeType)) {
      return;
    }
    // From here on this file could not be played. Close it at once.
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
    this.work = this.work.then(step).catch(() => {
      this.emit('failed', undefined);
      this.stop();
    });
  }

  private async begin(): Promise<void> {
    const { stream } = this;
    const { status } = this.getState();
    if (!stream || (status !== 'recording' && status !== 'paused')) {
      return;
    }
    const mimeType = firstSupported(this.types);
    const recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: bitsPerSecond,
    });
    const part: Part = {
      recorder,
      file: await scratchFile(),
      written: Promise.resolve(),
      bytes: 0,
    };
    recorder.ondataavailable = ({ data }) => {
      if (data.size === 0) {
        return;
      }
      part.bytes += data.size;
      this.update({ bytes: this.getState().bytes + data.size });
      part.written = part.written.then(() => part.file.write(data));
      // A full disk ends the recording with what has been written.
      part.written.catch(() => {
        this.emit('failed', undefined);
        this.stop();
      });
    };
    // The other end stopped showing, or this browser cannot go on.
    recorder.onerror = () => this.stop();
    this.part = part;
    this.parts += 1;
    this.size = this.currentSize();
    recorder.start(pieceMs);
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
    const { recorder, file } = part;
    if (recorder.state !== 'inactive') {
      const stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve));
      recorder.stop();
      await stopped;
    } else {
      // Its last piece and its end may still be on their way.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await part.written.catch(() => undefined);
    if (part.bytes === 0) {
      await file.discard();
      return;
    }
    this.emit('saved', {
      file: await file.finish(),
      extension: recorder.mimeType.includes('mp4') ? 'mp4' : 'webm',
      part: this.parts,
    });
  }
}

const isOneSize = (type: string) => /mp4/.test(type) && !/avc3|vp9|vp09|av01/.test(type);
