import { assistanceChannel, filesChannel, type SdpMessage } from '@lume/protocol';

import { PeerSession, type PeerSessionOptions } from './peer-session';

export type LumeHostOptions = PeerSessionOptions;

/**
 * The technician's end. It waits for the customer to propose a connection,
 * and receives their picture.
 */
export class LumeHost extends PeerSession {
  constructor(options: LumeHostOptions) {
    super('host', options);
  }

  protected override onMet(sameCopy: boolean): void {
    if (!sameCopy) {
      this.prepare();
    }
    // The customer's end repairs what is needed. Here there is only to wait.
  }

  protected override onDescription({ description, negotiation }: SdpMessage): void {
    if (this.pc && description.type === 'offer') {
      this.answer(this.pc, description, negotiation, true);
    }
  }

  private prepare(): RTCPeerConnection {
    const pc = this.replacePeer();
    const visit = this.other?.visit ?? null;
    const received = new Set<string>();
    pc.ondatachannel = ({ channel }) => {
      const kind =
        channel.label === assistanceChannel
          ? 'assistance'
          : channel.label === filesChannel
            ? 'files'
            : null;
      if (pc !== this.pc || !kind || received.has(kind)) {
        channel.close();
        return;
      }
      received.add(kind);
      this.emit(kind, { channel, visit });
    };
    return pc;
  }

  private answer(
    pc: RTCPeerConnection,
    offer: SdpMessage['description'],
    negotiation: string | undefined,
    mayStartOver: boolean,
  ): void {
    this.step(pc, async () => {
      try {
        await pc.setRemoteDescription(offer);
      } catch (error) {
        if (!mayStartOver) {
          throw error;
        }
        // The other end has replaced its connection and this one no longer fits.
        this.answer(this.prepare(), offer, negotiation, false);
        return;
      }
      await this.applyHeld(pc);
      const voice = pc
        .getTransceivers()
        .find((transceiver) => transceiver.receiver.track.kind === 'audio');
      if (voice && voice.sender !== this.voiceSender) {
        voice.direction = 'sendrecv';
        this.voiceSender = voice.sender;
        await voice.sender.replaceTrack(this.microphone);
      }
      await pc.setLocalDescription(await pc.createAnswer());
      if (pc.localDescription) {
        this.link.describe(pc.localDescription, negotiation);
      }
    });
  }
}
