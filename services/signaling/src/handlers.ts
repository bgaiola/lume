import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

import {
  iceCandidateMessageSchema,
  sdpMessageSchema,
  SIGNALING_EVENTS,
  type IceCandidateMessage,
  type PeerAwayEvent,
  type PeerJoinedEvent,
  type PeerLeftEvent,
  type SdpMessage,
  type SessionEndedEvent,
  type SignalingErrorEvent,
} from '@lume/protocol';
import { type Logger } from 'pino';
import { type DefaultEventsMap, type Server, type Socket } from 'socket.io';

import { type AuthenticatedPeer } from './auth';
import { Memory } from './memory';
import { across, opposite, type Farewell, type Room, type RoomRegistry, type Seat } from './rooms';
import { type SessionReporter } from './session-reporter';

interface SocketData {
  peer: AuthenticatedPeer;
}
export type SignalingSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>;
export type SignalingIo = Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;

export interface PresenceTimings {
  /** How long a seat is kept for somebody whose connection dropped. */
  graceMs: number;
  /** How long an empty session is kept before it is closed for good. */
  emptyRoomMs: number;
}

/**
 * What one end may send in ten seconds. A whole negotiation takes some twenty
 * kilobytes. Without a limit, a tampered application would fill the memory
 * with what the other end, also theirs, never takes.
 */
const allowance = { messages: 400, bytes: 256 * 1024 };
const windowMs = 10_000;

/** What a browser closes a connection with when its page is not there any more. */
const goingAway = 1001;

/** Tells the code with which a connection closes, before anybody hears that it has. */
function onClosing({ conn }: SignalingSocket, hear: (code: number) => void): void {
  const listen = (transport: object): void => {
    if ('socket' in transport && transport.socket instanceof EventEmitter) {
      transport.socket.prependOnceListener('close', hear);
    }
  };
  listen(conn.transport);
  conn.once('upgrade', listen);
}

/**
 * Who is present, who is told about it, and what may be relayed to whom.
 *
 * Nothing is ever broadcast. Every message goes to the one person across the
 * table, addressed by the server, so a peer cannot reach anybody outside its
 * own session or learn that they exist.
 */
export class SessionPresence {
  private readonly ended = new Memory<true>();
  /** Who attends the sessions that have changed hands, and how many times they had by then. */
  private readonly attending = new Memory<{ owner: string; turn: number }>();
  private closing = false;

  constructor(
    private readonly io: SignalingIo,
    private readonly rooms: RoomRegistry,
    private readonly log: Logger,
    private readonly reporter: SessionReporter,
    private readonly timings: PresenceTimings,
  ) {}

  /** Why somebody with a valid token does not come in, if there is a reason. */
  refusalOf(peer: AuthenticatedPeer): 'SESSION_ENDED' | 'HANDED_OVER' | null {
    if (this.ended.of(peer.sessionId)) {
      return 'SESSION_ENDED';
    }
    const attends = this.attending.of(peer.sessionId);
    const former = attends && attends.owner !== peer.owner && peer.turn < attends.turn;
    return peer.role === 'host' && former ? 'HANDED_OVER' : null;
  }

  /** Seat a socket whose token has been verified, and relay for it. */
  welcome(socket: SignalingSocket): void {
    const { role, sessionId, owner, instance, turn } = socket.data.peer;
    if (turn > (this.attending.of(sessionId)?.turn ?? 0)) {
      // The API only gives a token to whoever attends. This one is from after
      // the last handover known here, so word of another got lost.
      this.handOver(sessionId, owner, turn);
    }
    const taken = this.rooms.take({ role, sessionId, owner, instance, socketId: socket.id });
    if (!taken.ok) {
      this.log.warn({ sessionId, role }, 'seat taken by somebody else');
      this.refuse(socket.id, 'SESSION_FULL', 'this session is already open somewhere else');
      return;
    }
    const { room, seat, displaced } = taken;
    if (displaced) {
      // The same copy of the app coming back through a new connection does not
      // need to be told that it replaced itself.
      if (!instance || displaced.instance !== instance) {
        this.refuse(displaced.socketId, 'REPLACED', 'this session was opened in another window');
      } else {
        this.io.in(displaced.socketId).disconnectSockets(true);
      }
    }
    this.log.info({ sessionId, role, socketId: socket.id }, 'joined');

    const other = across(room, role);
    const unheard = room.unheard[role];
    delete room.unheard[role];
    if (other) {
      this.introduce(room, seat, other);
      if (other.away) {
        this.sayAway(seat, other);
      } else {
        this.introduce(room, other, seat);
      }
    } else if (unheard && instance) {
      // An application from before resuming existed starts from nothing each time.
      this.sayLeft(seat, unheard.who, unheard.reason);
    }
    this.relay(socket, room, seat);
    let pageGone = false;
    onClosing(socket, (code) => (pageGone = code === goingAway));
    socket.on('disconnect', (reason) =>
      this.dropped(room, seat, socket.id, pageGone ? 'page gone' : reason),
    );
  }

  /**
   * Somebody else attends this session now. The seat is theirs at once, and the
   * former technician does not get it back with a token from before.
   */
  handOver(sessionId: string, to: string, turn: number): void {
    if (turn < (this.attending.of(sessionId)?.turn ?? 0)) {
      // Two handovers in a row, and word of the first arrived last.
      return;
    }
    this.attending.keep(sessionId, { owner: to, turn });
    const room = this.rooms.get(sessionId);
    const seat = room?.host;
    if (!room || !seat || seat.owner === to) {
      return;
    }
    this.leave(room, seat, 'handed-over');
    if (!seat.away) {
      this.refuse(seat.socketId, 'HANDED_OVER', 'somebody else attends this session now');
    }
  }

  /** Close a session for everybody in it. Its tokens stop working. */
  end(sessionId: string, reason: SessionEndedEvent['reason']): void {
    this.ended.keep(sessionId, true);
    const room = this.rooms.get(sessionId);
    if (!room) {
      return;
    }
    this.log.info({ sessionId, reason }, 'session ended');
    this.rooms.remove(room);
    for (const seat of [room.client, room.host]) {
      if (!seat || seat.away) {
        continue;
      }
      if (seat.instance) {
        const event: SessionEndedEvent = { reason };
        this.io.to(seat.socketId).emit(SIGNALING_EVENTS.sessionEnded, event);
      } else {
        // Older applications only understand that the other person has gone.
        const other = across(room, seat.role);
        this.sayLeft(seat, other ?? seat, 'left');
      }
      this.io.in(seat.socketId).disconnectSockets(true);
    }
  }

  /** Stop reacting to disconnections: the service is going down, not the people. */
  shutdown(): void {
    this.closing = true;
    this.rooms.clear();
  }

  private relay(socket: SignalingSocket, room: Room, seat: Seat): void {
    const spending = room.spending[seat.role];
    const affords = (cost: { messages?: number; bytes?: number }): boolean => {
      const now = Date.now();
      if (now - spending.since > windowMs) {
        Object.assign(spending, { since: now, messages: 0, bytes: 0 });
      }
      spending.messages += cost.messages ?? 0;
      spending.bytes += cost.bytes ?? 0;
      const fits = spending.messages <= allowance.messages && spending.bytes <= allowance.bytes;
      if (!fits && socket.connected) {
        this.log.warn({ sessionId: room.sessionId, role: seat.role }, 'sends too much');
        socket.disconnect(true);
      }
      return fits;
    };

    // All of them count, also the ones that nobody here listens to.
    socket.use((_event, next) => {
      if (affords({ messages: 1 })) {
        next();
      }
    });

    socket.on(SIGNALING_EVENTS.check, (answer: unknown) => {
      if (typeof answer === 'function') {
        (answer as () => void)();
      }
    });

    const pass = (event: string, read: (raw: unknown) => SdpMessage | IceCandidateMessage | null) =>
      socket.on(event, (raw: unknown) => {
        const message = read(raw);
        if (!message) {
          this.error(socket.id, 'MALFORMED', `malformed ${event} message`);
          return;
        }
        const other = across(room, seat.role);
        if (!other || other.away) {
          this.error(socket.id, 'PEER_NOT_FOUND', 'the other participant is not connected');
          return;
        }
        if (affords({ bytes: Buffer.byteLength(JSON.stringify(message)) })) {
          this.io
            .to(other.socketId)
            .emit(event, { ...message, to: other.socketId, from: socket.id });
        }
      });
    pass(SIGNALING_EVENTS.sdp, (raw) => sdpMessageSchema.safeParse(raw).data ?? null);
    pass(SIGNALING_EVENTS.ice, (raw) => iceCandidateMessageSchema.safeParse(raw).data ?? null);
  }

  private dropped(room: Room, seat: Seat, socketId: string, reason: string): void {
    if (this.closing || room[seat.role] !== seat || seat.socketId !== socketId) {
      return;
    }
    this.log.info({ sessionId: room.sessionId, role: seat.role, reason }, 'connection dropped');
    // Closing the socket in good order is how the SDK says goodbye. When the
    // page has no time for it, as when the whole browser closes, the browser
    // still says that it is gone. A lid that closes or a cable never say
    // anything. An application from before resuming existed has given up either
    // way.
    if (['client namespace disconnect', 'page gone'].includes(reason) || !seat.instance) {
      this.leave(room, seat, 'left');
      return;
    }
    seat.away = true;
    const other = across(room, seat.role);
    if (other && !other.away) {
      this.sayAway(other, seat);
    }
    seat.timer = setTimeout(() => this.leave(room, seat, 'timeout'), this.timings.graceMs);
  }

  private leave(room: Room, seat: Seat, reason: Farewell['reason']): void {
    if (!this.rooms.vacate(room, seat)) {
      return;
    }
    this.log.info({ sessionId: room.sessionId, role: seat.role, reason }, 'left');
    const other = across(room, seat.role);
    if (other && !other.away) {
      this.sayLeft(other, seat, reason);
      return;
    }
    room.unheard[opposite(seat.role)] = { who: seat, reason };
    if (other) {
      return;
    }
    if (!room.used) {
      // The technician closed the page before the customer arrived. The link
      // they sent has its own expiry, and they can come back until then.
      this.rooms.remove(room);
      return;
    }
    // Whoever reloads the page says goodbye like whoever closes it, and when
    // the network fails on this side both vanish with their call still
    // running. So it waits for them, whatever the reason.
    const since = new Date();
    room.timer = setTimeout(() => {
      this.rooms.remove(room);
      this.ended.keep(room.sessionId, true);
      void this.reporter.reportEnded(room.sessionId, since);
    }, this.timings.emptyRoomMs);
  }

  private introduce(room: Room, who: Seat, to: Seat): void {
    if (to.away) {
      return;
    }
    const event: PeerJoinedEvent = {
      role: who.role,
      socketId: who.socketId,
      sessionId: room.sessionId,
      ...(who.instance ? { instance: who.instance } : {}),
      // Tells the same person coming back from somebody new, and nothing else.
      visit: createHash('sha256')
        .update(`${room.sessionId}:${who.owner}`)
        .digest('hex')
        .slice(0, 16),
    };
    this.io.to(to.socketId).emit(SIGNALING_EVENTS.peerJoined, event);
  }

  private sayAway(to: Seat, who: Seat): void {
    const event: PeerAwayEvent = {
      role: who.role,
      socketId: who.socketId,
      graceSeconds: Math.max(1, Math.round(this.timings.graceMs / 1000)),
    };
    this.io.to(to.socketId).emit(SIGNALING_EVENTS.peerAway, event);
  }

  private sayLeft(to: Seat, who: Seat, reason: Farewell['reason']): void {
    const event: PeerLeftEvent = {
      role: who === to ? (to.role === 'host' ? 'client' : 'host') : who.role,
      socketId: who.socketId,
      reason,
    };
    this.io.to(to.socketId).emit(SIGNALING_EVENTS.peerLeft, event);
  }

  private error(socketId: string, code: SignalingErrorEvent['code'], message: string): void {
    const event: SignalingErrorEvent = { code, message };
    this.io.to(socketId).emit(SIGNALING_EVENTS.error, event);
  }

  private refuse(socketId: string, code: SignalingErrorEvent['code'], message: string): void {
    this.error(socketId, code, message);
    this.io.in(socketId).disconnectSockets(true);
  }
}
