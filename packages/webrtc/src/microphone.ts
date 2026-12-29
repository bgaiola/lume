import { Observable } from './observable';

export interface MicrophoneState {
  status: 'off' | 'asking' | 'on' | 'blocked';
}

export interface MicrophoneOptions {
  /** Puts the voice into the connection, or takes it out. */
  send(track: MediaStreamTrack | null): Promise<void>;
  open?(): Promise<MediaStream>;
}

/**
 * This person's microphone. `on` from the moment it listens until it is
 * closed, so what the interface shows is never quieter than the truth.
 */
export class Microphone extends Observable<
  MicrophoneState,
  { started: undefined; stopped: undefined }
> {
  private track: MediaStreamTrack | null = null;

  constructor(private readonly options: MicrophoneOptions) {
    super({ status: 'off' });
  }

  get live(): boolean {
    return this.track !== null;
  }

  /** It listens, or is about to. */
  get open(): boolean {
    const { status } = this.getState();
    return status === 'on' || status === 'asking';
  }

  async talk(): Promise<void> {
    if (this.track || this.getState().status === 'asking') {
      return;
    }
    this.update({ status: 'asking' });
    let stream: MediaStream;
    try {
      stream = await (this.options.open ?? openMicrophone)();
    } catch {
      this.update({ status: this.getState().status === 'asking' ? 'blocked' : 'off' });
      return;
    }
    const [track] = stream.getAudioTracks();
    if (!track || this.getState().status !== 'asking') {
      stream.getTracks().forEach((unwanted) => unwanted.stop());
      this.update({ status: 'off' });
      return;
    }
    this.track = track;
    track.addEventListener('ended', () => {
      if (this.track === track) {
        this.hush();
      }
    });
    this.update({ status: 'on' });
    this.emit('started', undefined);
    try {
      await this.options.send(track);
    } catch {
      if (this.track === track) {
        this.close('blocked');
      }
    }
  }

  /** Also while the browser is still asking for permission. */
  hush(): void {
    this.close('off');
  }

  private close(status: 'off' | 'blocked'): void {
    const { track } = this;
    this.track = null;
    track?.stop();
    this.update({ status });
    if (track) {
      void this.options.send(null).catch(() => undefined);
      this.emit('stopped', undefined);
    }
  }
}

const openMicrophone = (): Promise<MediaStream> =>
  navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
