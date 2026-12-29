import { assistanceChannel, filesChannel, type SdpMessage } from '@lume/protocol';

import { AdaptiveBitrateController, type AdaptiveBitrateConfig } from './adaptive-bitrate';
import {
  applyVideoCodecPreference,
  DEFAULT_VIDEO_CODEC_PREFERENCE,
  type LumePreferredCodec,
} from './codec-preference';
import { PeerSession, type PeerSessionOptions } from './peer-session';

export interface LumeClientOptions extends PeerSessionOptions {
  /** Overrides for the bitrate control loop. */
  adaptiveBitrate?: Partial<AdaptiveBitrateConfig>;
  /** Codecs in order of preference. VP9 first keeps small text readable. */
  preferredCodecs?: readonly LumePreferredCodec[];
  /** How long to keep trying after a session that worked has stopped working. */
  patienceMs?: number;
}

/** What is being shown decides what to give up when the network is slow. */
export type PictureKind = 'screen' | 'camera';

/** The network often comes back alone within this. */
const settleMs = 1_500;
/** Time a new attempt gets before the next one. */
const attemptMs = 8_000;

/**
 * The customer's end. It shows a picture, and it is the one who proposes how
 * to connect, so the two ends never propose at the same time.
 *
 * It can be in the session without showing anything, start later, change what
 * it shows and stop, all on the same connection.
 */
export class LumeClient extends PeerSession {
  private readonly bitrate: AdaptiveBitrateController;
  private readonly codecs: readonly LumePreferredCodec[];
  private readonly patienceMs: number;
  private picture: { track: MediaStreamTrack; kind: PictureKind } | null = null;
  private pictureSender: RTCRtpSender | null = null;
  private negotiation = '';
  private attempt: ReturnType<typeof setTimeout> | undefined;
  private patience: ReturnType<typeof setTimeout> | undefined;
  /** Whether the two ever got to work together, on any connection. */
  private met = false;

  constructor(options: LumeClientOptions) {
    super('client', options);
    this.codecs = options.preferredCodecs ?? DEFAULT_VIDEO_CODEC_PREFERENCE;
    this.patienceMs = options.patienceMs ?? 10 * 60_000;
    this.bitrate = new AdaptiveBitrateController(options.adaptiveBitrate, (change) =>
      this.emit('bitrateChange', change),
    );
  }

  /** Show something else, or nothing with `null`. The caller owns the stream. */
  async setPicture(stream: MediaStream | null, kind: PictureKind = 'screen'): Promise<void> {
    const track = stream?.getVideoTracks()[0] ?? null;
    if (track && 'contentHint' in track) {
      track.contentHint = kind === 'screen' ? 'detail' : 'motion';
    }
    this.picture = track ? { track, kind } : null;
    await this.showPicture();
  }

  override disconnect(...reason: Parameters<PeerSession['disconnect']>): void {
    clearTimeout(this.attempt);
    clearTimeout(this.patience);
    super.disconnect(...reason);
  }

  protected override onMet(sameCopy: boolean): void {
    if (sameCopy) {
      // Only the connection to the service was lost. If the direct one is
      // working there is nothing to repair.
      if (!this.flowing) {
        this.propose(true);
      }
      return;
    }
    const pc = this.replacePeer();
    this.emit('assistance', {
      channel: pc.createDataChannel(assistanceChannel, { ordered: true }),
      visit: this.other?.visit ?? null,
    });
    this.emit('files', {
      channel: pc.createDataChannel(filesChannel, { ordered: true }),
      visit: this.other?.visit ?? null,
    });
    const video = pc.addTransceiver('video', { direction: 'sendonly' });
    applyVideoCodecPreference(video, this.codecs);
    this.pictureSender = video.sender;
    const voice = pc.addTransceiver('audio', { direction: 'sendrecv' });
    this.voiceSender = voice.sender;
    if (this.microphone) {
      void voice.sender.replaceTrack(this.microphone);
    }
    void this.showPicture();
    this.bitrate.start(pc, video.sender);
    this.propose(false);
  }

  protected override onDescription({ description, negotiation }: SdpMessage): void {
    const { pc } = this;
    // An answer to an offer already replaced would undo the newer one. Older
    // technicians' pages do not name the offer they answer.
    if (
      !pc ||
      description.type !== 'answer' ||
      (negotiation && negotiation !== this.negotiation)
    ) {
      return;
    }
    this.step(pc, async () => {
      if (pc.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription(description);
        await this.applyHeld(pc);
      }
    });
  }

  protected override onConnectionState(state: RTCPeerConnectionState): void {
    if (state === 'connected') {
      clearTimeout(this.attempt);
      this.met = true;
    } else if (state === 'disconnected') {
      this.tryAgainIn(settleMs);
    } else if (state === 'failed') {
      this.tryAgainIn(0);
    }
  }

  protected override discard(): void {
    clearTimeout(this.attempt);
    this.bitrate.stop();
    this.pictureSender = null;
    super.discard();
  }

  protected override onRefresh(): void {
    if (this.stopped || this.flowing || !this.met) {
      clearTimeout(this.patience);
      this.patience = undefined;
    } else {
      this.patience ??= setTimeout(
        () =>
          this.disconnect(
            this.link.connected && this.currentPresence !== 'here'
              ? 'host-left'
              : 'connection-lost',
          ),
        this.patienceMs,
      );
    }
  }

  private propose(restart: boolean): void {
    const { pc } = this;
    if (!pc) {
      return;
    }
    const negotiation = crypto.randomUUID();
    this.negotiation = negotiation;
    this.step(pc, async () => {
      if (negotiation !== this.negotiation || !this.reachable) {
        return;
      }
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: restart }));
      if (pc.localDescription) {
        this.link.describe(pc.localDescription, negotiation);
      }
    });
    this.tryAgainIn(attemptMs);
  }

  /** Repeats until the direct connection works or the session is over. */
  private tryAgainIn(delay: number): void {
    clearTimeout(this.attempt);
    this.attempt = setTimeout(() => {
      if (this.stopped || !this.pc || this.flowing) {
        return;
      }
      if (this.reachable) {
        // The service may be as unreachable as the other person without knowing it yet.
        this.link.check();
        this.propose(true);
      } else {
        // Meeting again starts the next attempt. This one only covers for a lost message.
        this.tryAgainIn(attemptMs);
      }
    }, delay);
  }

  private async showPicture(): Promise<void> {
    const { pictureSender: sender, picture } = this;
    if (!sender) {
      return;
    }
    await sender.replaceTrack(picture?.track ?? null);
    if (picture) {
      // Reading matters more than smoothness on a screen. The opposite with a camera.
      const parameters = sender.getParameters() as RTCRtpSendParameters & {
        degradationPreference?: string;
      };
      parameters.degradationPreference =
        picture.kind === 'screen' ? 'maintain-resolution' : 'balanced';
      await sender.setParameters(parameters).catch(() => undefined);
    }
  }
}
