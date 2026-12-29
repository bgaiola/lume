import { type PeerLeftEvent, type SignalingRole } from '@lume/protocol';

/**
 * Who is in each session, in memory.
 *
 * A session has two seats, one per role. A seat belongs to a person rather
 * than to a connection: the technician's user id, or the participant named in
 * the customer's token. That is what lets somebody whose Wi-Fi dropped sit
 * down again, and what stops anybody else from taking their place.
 */
export interface Seat {
  readonly role: SignalingRole;
  readonly owner: string;
  /** This running copy of the app. Older versions do not name themselves. */
  readonly instance: string | null;
  socketId: string;
  /** Set while the connection is down and the seat is being kept. */
  away: boolean;
  timer: NodeJS.Timeout | null;
}

/** What one end has sent lately. It outlives their connection, so coming back does not reset it. */
export interface Spending {
  since: number;
  messages: number;
  bytes: number;
}

export interface Room {
  readonly sessionId: string;
  host: Seat | null;
  client: Seat | null;
  /** True once a customer has been here. A code nobody used stays usable. */
  used: boolean;
  /** Who left while this role was not there to hear it. */
  readonly unheard: Partial<Record<SignalingRole, Farewell>>;
  readonly spending: Record<SignalingRole, Spending>;
  timer: NodeJS.Timeout | null;
}

export interface Farewell {
  readonly who: Seat;
  readonly reason: NonNullable<PeerLeftEvent['reason']>;
}

export type Arrival = Pick<Seat, 'role' | 'owner' | 'instance' | 'socketId'> & {
  sessionId: string;
};

export type SeatResult =
  | {
      ok: true;
      room: Room;
      seat: Seat;
      /** A live connection of the same person that has just been displaced. */
      displaced: Seat | null;
    }
  | { ok: false };

export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();

  /**
   * Sit somebody down, or refuse when the seat is somebody else's.
   *
   * A seat being kept is as taken as an occupied one. Otherwise, whoever knows
   * the code could sit in for a customer whose Wi-Fi has just dropped.
   */
  take(arrival: Arrival): SeatResult {
    const { sessionId, ...person } = arrival;
    const { role, owner } = person;
    let room = this.rooms.get(sessionId);
    const current = room?.[role] ?? null;
    if (current && current.owner !== owner) {
      return { ok: false };
    }
    if (!room) {
      room = {
        sessionId,
        host: null,
        client: null,
        used: false,
        unheard: {},
        spending: { host: nothingYet(), client: nothingYet() },
        timer: null,
      };
      this.rooms.set(sessionId, room);
    }
    cancel(room);
    if (current) {
      cancel(current);
    }
    const seat: Seat = { ...person, away: false, timer: null };
    room[role] = seat;
    room.used ||= role === 'client';
    return { ok: true, room, seat, displaced: current && !current.away ? current : null };
  }

  /** Empty a seat. Returns false when it had already passed to somebody else. */
  vacate(room: Room, seat: Seat): boolean {
    if (room[seat.role] !== seat) {
      return false;
    }
    cancel(seat);
    room[seat.role] = null;
    return true;
  }

  get(sessionId: string): Room | null {
    return this.rooms.get(sessionId) ?? null;
  }

  remove(room: Room): void {
    cancel(room);
    for (const seat of [room.host, room.client]) {
      if (seat) {
        cancel(seat);
      }
    }
    if (this.rooms.get(room.sessionId) === room) {
      this.rooms.delete(room.sessionId);
    }
  }

  clear(): void {
    for (const room of [...this.rooms.values()]) {
      this.remove(room);
    }
  }

  get size(): number {
    return this.rooms.size;
  }
}

const nothingYet = (): Spending => ({ since: 0, messages: 0, bytes: 0 });

export const opposite = (role: SignalingRole): SignalingRole =>
  role === 'host' ? 'client' : 'host';

export const across = (room: Room, role: SignalingRole): Seat | null => room[opposite(role)];

function cancel(item: { timer: NodeJS.Timeout | null }): void {
  if (item.timer) {
    clearTimeout(item.timer);
    item.timer = null;
  }
}
