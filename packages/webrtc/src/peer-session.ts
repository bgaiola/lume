import {
  type IceCandidateMessage,
  type PeerJoinedEvent,
  type PeerLeftEvent,
  type SdpMessage,
  type SignalingErrorEvent,
  type SignalingRole,
} from '@lume/protocol';

import { type BitrateChangePayload } from './adaptive-bitrate';
import { TypedEmitter } from './events';
import { SignalingLink } from './signaling-link';
import {
  type LumeDisconnectReason,
  type LumeIceServer,
  type LumePeerState,
  type LumePresence,
} from './types';

export interface PeerSessionOptions {
  signalingUrl: string;
  /** Opens one session, in one role. Not the account's token. */
  token: string;
  sessionCode: string;
  iceServers: LumeIceServer[];
}

/** A channel, and who is at the other end of it. */
export interface PeerChannel {
  channel: RTCDataChannel;
  /** The same while it is the same person. Null with an older service. */
  visit: string | null;
}

export type PeerSessionEvents = {
  stateChange: { state: LumePeerState };
  presence: { presence: LumePresence; visit: string | null };
  /**
   * A new connection between the two brings new channels. The previous ones are
   * closed by then, and so is every permission given through them.
   */
  assistance: PeerChannel;
  files: PeerChannel;
  /** What arrives from the other person. Null when that connection is over. */
  picture: { stream: MediaStream | null };
  voice: { stream: MediaStream | null };
  bitrateChange: BitrateChangePayload;
  /** The last event. Nothing works after it. */
  disconnect: { reason: LumeDisconnectReason };
};

/** What the service waits as well for whoever has lost the connection. */
const missedMs = 90_000;

const reasonFor: Partial<Record<SignalingErrorEvent['code'], LumeDisconnectReason>> = {
  SESSION_ENDED: 'ended',
  SESSION_FULL: 'busy',
  REPLACED: 'replaced',
  HANDED_OVER: 'handed-over',
};

/**
 * What both ends of a session have in common.
 *
 * Two connections with separate lives: the service that introduces the two
 * people, and the direct one that carries picture, sound and messages. Losing
 * either one is an ordinary event. The session goes on until somebody ends it
 * or there is no reasonable hope left.
 */
export abstract class PeerSession extends TypedEmitter<PeerSessionEvents> {
  protected readonly link: SignalingLink;
  protected pc: RTCPeerConnection | null = null;
  protected other: PeerJoinedEvent | null = null;
  protected voiceSender: RTCRtpSender | null = null;
  protected microphone: MediaStreamTrack | null = null;
  protected stopped = false;
  /** Whether this connection has ever worked. Decides between "connecting" and "again". */
  protected worked = false;

  private state: LumePeerState = 'idle';
  private presence: LumePresence = 'absent';
  /** Who that is about. Somebody else may be there after a cut. */
  private visit: string | null = null;
  /** Whether the service has ever let this end in. */
  private seated = false;
  /** Whether it has said anything about the other person since it is connected. */
  private told = false;
  private absence: ReturnType<typeof setTimeout> | undefined;
  private steps: Promise<void> = Promise.resolve();
  private held: RTCIceCandidateInit[] = [];

  protected constructor(
    role: SignalingRole,
    protected readonly options: PeerSessionOptions,
  ) {
    super();
    this.link = new SignalingLink({
      url: options.signalingUrl,
      role,
      token: options.token,
      sessionCode: options.sessionCode,
    });
    this.link.on('up', () => {
      this.told = false;
      this.refresh();
    });
    this.link.on('seated', () => {
      this.seated = true;
      if (!this.told) {
        this.miss();
      }
      this.refresh();
    });
    this.link.on('down', () => this.refresh());
    this.link.on('joined', (event) => this.meet(event));
    this.link.on('away', () => this.setPresence('away'));
    this.link.on('left', (event) => this.part(event));
    this.link.on('ended', ({ reason }) =>
      this.disconnect(reason === 'expired' ? 'expired' : 'ended'),
    );
    this.link.on('refused', ({ code }) => this.disconnect(reasonFor[code] ?? 'refused'));
    this.link.on('description', (message) => this.onDescription(message));
    this.link.on('candidate', (message) => this.receiveCandidate(message));
  }

  get currentState(): LumePeerState {
    return this.state;
  }

  get currentPresence(): LumePresence {
    return this.presence;
  }

  /** Nobody is at the other end, and no connection could still be reaching them. */
  get alone(): boolean {
    return !this.flowing && (this.presence === 'absent' || this.presence === 'changing');
  }

  /** For reading statistics. Everything else belongs to this class. */
  get peerConnection(): RTCPeerConnection | null {
    return this.pc;
  }

  connect(): void {
    if (this.stopped) {
      throw new Error('This session is over. Create a new one.');
    }
    this.link.open();
    this.refresh();
  }

  /** Leave for good. */
  disconnect(reason: LumeDisconnectReason = 'user'): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    clearTimeout(this.absence);
    // First the service, so the other end knows this was on purpose before the
    // direct connection goes quiet.
    this.link.close();
    this.discard();
    this.refresh();
    this.emit('disconnect', { reason });
    this.clearAllListeners();
  }

  /** Talk, or stop talking with `null`. The caller owns the track. */
  async setMicrophone(track: MediaStreamTrack | null): Promise<void> {
    this.microphone = track;
    await this.voiceSender?.replaceTrack(track);
  }

  /** The other person arrived, or came back from a cut. */
  protected abstract onMet(sameCopy: boolean): void;
  protected abstract onDescription(message: SdpMessage): void;
  protected onConnectionState(_state: RTCPeerConnectionState): void {}
  protected onRefresh(): void {}

  protected get flowing(): boolean {
    return this.pc?.connectionState === 'connected';
  }

  protected get reachable(): boolean {
    return this.link.connected && this.presence === 'here';
  }

  /** A new direct connection. The previous one, if any, is closed. */
  protected replacePeer(): RTCPeerConnection {
    this.discard();
    const pc = new RTCPeerConnection({
      iceServers: this.options.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (pc === this.pc) {
        this.link.candidate(candidate);
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc === this.pc) {
        this.worked ||= pc.connectionState === 'connected';
        this.refresh();
        this.onConnectionState(pc.connectionState);
      }
    };
    pc.ontrack = ({ track }) => {
      if (pc === this.pc) {
        this.emit(track.kind === 'audio' ? 'voice' : 'picture', {
          stream: new MediaStream([track]),
        });
      }
    };
    return pc;
  }

  protected discard(): void {
    const { pc } = this;
    this.pc = null;
    this.voiceSender = null;
    this.worked = false;
    this.held = [];
    // A closed connection never answers what it was asked. Nobody waits for it.
    this.steps = Promise.resolve();
    if (pc) {
      pc.close();
      this.emit('picture', { stream: null });
      this.emit('voice', { stream: null });
    }
  }

  /** Steps of a negotiation run one by one, and stop when their connection is replaced. */
  protected step(pc: RTCPeerConnection, run: () => Promise<void>): void {
    this.steps = this.steps.then(async () => {
      if (pc !== this.pc) {
        return;
      }
      try {
        await run();
      } catch (error) {
        if (pc === this.pc) {
          console.warn('[lume] a step of the negotiation failed', error);
        }
      }
    });
  }

  /** Candidates that arrived before the description they belong to. */
  protected async applyHeld(pc: RTCPeerConnection): Promise<void> {
    const held = this.held.splice(0);
    await Promise.all(held.map((candidate) => addCandidate(pc, candidate)));
  }

  protected refresh(): void {
    const next = this.describeState();
    if (next !== this.state) {
      this.state = next;
      this.emit('stateChange', { state: next });
    }
    this.onRefresh();
  }

  private describeState(): LumePeerState {
    if (this.stopped) {
      return 'closed';
    }
    if (this.flowing) {
      return 'connected';
    }
    if (!this.seated) {
      return 'signaling-connecting';
    }
    if (this.presence === 'absent' || this.presence === 'changing') {
      return this.link.connected ? 'awaiting-peer' : 'reconnecting';
    }
    return this.worked || !this.reachable ? 'reconnecting' : 'negotiating';
  }

  private setPresence(presence: LumePresence): void {
    // The service only talks about the other person to whoever is in.
    this.seated = true;
    this.told = true;
    clearTimeout(this.absence);
    const visit = this.other?.visit ?? null;
    if (this.presence !== presence || this.visit !== visit) {
      this.presence = presence;
      this.visit = visit;
      this.emit('presence', { presence, visit });
    }
    this.refresh();
  }

  /**
   * The service starts again without memory of who was there. Whoever is still
   * there says so in a moment. If not, this end is the only one who can tell.
   */
  private miss(): void {
    if (this.presence === 'here' || this.presence === 'away') {
      this.setPresence('away');
      this.absence = setTimeout(() => this.setPresence('absent'), missedMs);
    }
  }

  private meet(event: PeerJoinedEvent): void {
    const { other } = this;
    // Older applications have no name for their running copy. They cannot come
    // back from a cut either, so a new connection is always a new copy.
    const sameCopy =
      other !== null &&
      (event.instance
        ? event.instance === other.instance
        : !other.instance && event.socketId === other.socketId);
    this.other = event;
    this.setPresence('here');
    this.onMet(sameCopy && this.pc !== null && this.pc.connectionState !== 'closed');
  }

  private part({ reason }: PeerLeftEvent): void {
    if (reason !== 'timeout') {
      // On purpose. Whatever comes next is a new connection.
      this.discard();
      this.other = null;
    }
    // Otherwise the direct connection stays: it may still be working, and if
    // it is not, the same copy can pick it up when it comes back.
    this.setPresence(reason === 'handed-over' ? 'changing' : 'absent');
  }

  private receiveCandidate({ candidate }: IceCandidateMessage): void {
    const { pc } = this;
    if (!pc || !candidate) {
      return;
    }
    this.step(pc, async () => {
      if (!pc.remoteDescription || pc.signalingState === 'have-local-offer') {
        this.held.push(candidate);
      } else {
        await addCandidate(pc, candidate);
      }
    });
  }
}

/** One left over from an attempt already abandoned is refused, and that is fine. */
async function addCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit): Promise<void> {
  await pc.addIceCandidate(candidate).catch(() => undefined);
}
