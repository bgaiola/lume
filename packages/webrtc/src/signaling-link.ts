import {
  iceCandidateMessageSchema,
  peerAwayEventSchema,
  peerJoinedEventSchema,
  peerLeftEventSchema,
  sdpMessageSchema,
  sessionEndedEventSchema,
  signalingErrorEventSchema,
  SIGNALING_EVENTS,
  type IceCandidateMessage,
  type PeerAwayEvent,
  type PeerJoinedEvent,
  type PeerLeftEvent,
  type SdpMessage,
  type SessionEndedEvent,
  type SignalingErrorEvent,
  type SignalingRole,
} from '@lume/protocol';
import { io, type Socket } from 'socket.io-client';

import { TypedEmitter } from './events';

export interface SignalingLinkOptions {
  url: string;
  role: SignalingRole;
  token: string;
  sessionCode: string;
}

type RefusalCode = SignalingErrorEvent['code'];

type SignalingLinkEvents = {
  /** Connected, for the first time or again. */
  up: undefined;
  /** The place in the session is theirs. */
  seated: undefined;
  /** The connection dropped. It is already being made again. */
  down: undefined;
  joined: PeerJoinedEvent;
  away: PeerAwayEvent;
  left: PeerLeftEvent;
  ended: SessionEndedEvent;
  description: SdpMessage;
  candidate: IceCandidateMessage;
  /** Trying again would get the same answer. */
  refused: { code: RefusalCode };
};

interface Schema<T> {
  safeParse(raw: unknown): { success: true; data: T } | { success: false };
}

const finalRefusals = new Set<RefusalCode>([
  'INVALID_TOKEN',
  'INVALID_SESSION',
  'SESSION_FULL',
  'SESSION_ENDED',
  'REPLACED',
  'HANDED_OVER',
]);
const usualWaits = {
  /** For an answer that proves the connection works. */
  answerMs: 2_500,
  /** Before coming back when the service itself closed the connection. */
  reopenMs: 1_500,
};

/**
 * The connection to the service that introduces the two people.
 *
 * It keeps itself up for as long as the session lasts: whoever uses it only
 * hears about losing and regaining it. Nothing written while it is down is
 * kept, because an offer from before the cut is worse than none.
 */
export class SignalingLink extends TypedEmitter<SignalingLinkEvents> {
  /** Names this running copy, so the other end can tell a reload from a cut. */
  readonly instance = crypto.randomUUID();
  private socket: Socket | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private checking = false;

  constructor(
    private readonly options: SignalingLinkOptions,
    private readonly waits = usualWaits,
  ) {
    super();
  }

  get connected(): boolean {
    return this.socket?.connected ?? false;
  }

  open(): void {
    if (this.socket) {
      return;
    }
    const { url, role, token, sessionCode } = this.options;
    const socket = io(url, {
      forceNew: true,
      transports: ['websocket', 'polling'],
      // Some company networks block WebSocket. Without this it is never retried another way.
      tryAllTransports: true,
      auth: { role, token, sessionCode, instance: this.instance },
      reconnectionDelay: 500,
      reconnectionDelayMax: 4_000,
      timeout: 10_000,
    });
    this.socket = socket;

    socket.on('connect', () => {
      this.emit('up', undefined);
      // The service only answers to whoever it has let in.
      socket.emit(SIGNALING_EVENTS.check, () => this.emit('seated', undefined));
    });
    socket.on('disconnect', (reason) => {
      socket.sendBuffer = [];
      this.emit('down', undefined);
      if (reason === 'io server disconnect') {
        this.reopen(socket);
      }
    });
    socket.on('connect_error', (error) => {
      const code = refusalCode((error as Error & { data?: unknown }).data);
      if (code && finalRefusals.has(code)) {
        this.refuse(code);
      } else if (!socket.active) {
        // Refused by the service itself, so Socket.io will not try again alone.
        this.reopen(socket);
      }
    });
    socket.on(SIGNALING_EVENTS.error, (raw: unknown) => {
      const code = refusalCode(raw);
      if (code && finalRefusals.has(code)) {
        this.refuse(code);
      }
    });
    this.pass(socket, SIGNALING_EVENTS.peerJoined, peerJoinedEventSchema, 'joined');
    this.pass(socket, SIGNALING_EVENTS.peerAway, peerAwayEventSchema, 'away');
    this.pass(socket, SIGNALING_EVENTS.peerLeft, peerLeftEventSchema, 'left');
    this.pass(socket, SIGNALING_EVENTS.sessionEnded, sessionEndedEventSchema, 'ended');
    this.pass(socket, SIGNALING_EVENTS.sdp, sdpMessageSchema, 'description');
    this.pass(socket, SIGNALING_EVENTS.ice, iceCandidateMessageSchema, 'candidate');

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.check);
      document.addEventListener('visibilitychange', this.wake);
    }
  }

  /** Leave for good. The other person is told at once. */
  close(): void {
    clearTimeout(this.retry);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.check);
      document.removeEventListener('visibilitychange', this.wake);
    }
    const { socket } = this;
    this.socket = null;
    socket?.removeAllListeners();
    socket?.disconnect();
  }

  describe(description: RTCSessionDescription, negotiation?: string): void {
    this.send(SIGNALING_EVENTS.sdp, {
      description: { type: description.type, sdp: description.sdp },
      ...(negotiation ? { negotiation } : {}),
    });
  }

  candidate(candidate: RTCIceCandidate | null): void {
    this.send(SIGNALING_EVENTS.ice, { candidate: candidate?.toJSON() ?? null });
  }

  /**
   * Find out whether the connection still works, and replace it if it does not.
   *
   * After changing networks a dead connection looks alive for up to twenty
   * seconds, which is exactly when it is needed.
   */
  readonly check = (): void => {
    const { socket } = this;
    if (!socket?.connected || this.checking) {
      return;
    }
    this.checking = true;
    socket.timeout(this.waits.answerMs).emit(SIGNALING_EVENTS.check, (error: Error | null) => {
      this.checking = false;
      if (error && socket.connected) {
        socket.io.engine.close();
      }
    });
  };

  private readonly wake = (): void => {
    if (document.visibilityState === 'visible') {
      this.check();
    }
  };

  private send(event: string, message: object): void {
    if (this.socket?.connected) {
      // The service addresses every message itself. The fields stay for older versions.
      this.socket.emit(event, { to: '', from: this.socket.id ?? '', ...message });
    }
  }

  private pass<K extends keyof SignalingLinkEvents>(
    socket: Socket,
    event: string,
    schema: Schema<SignalingLinkEvents[K]>,
    as: K,
  ): void {
    socket.on(event, (raw: unknown) => {
      const parsed = schema.safeParse(raw);
      if (parsed.success) {
        this.emit(as, parsed.data);
      }
    });
  }

  private refuse(code: RefusalCode): void {
    this.close();
    this.emit('refused', { code });
  }

  private reopen(socket: Socket): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      if (this.socket === socket && !socket.connected) {
        socket.connect();
      }
    }, this.waits.reopenMs);
  }
}

function refusalCode(raw: unknown): RefusalCode | null {
  const parsed = signalingErrorEventSchema.pick({ code: true }).safeParse(raw);
  return parsed.success ? parsed.data.code : null;
}
