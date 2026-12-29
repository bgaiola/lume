import { beforeEach, describe, expect, it } from 'vitest';

import { across, RoomRegistry, type Arrival } from './rooms';

const SESSION = 'clh1234567890abcdefghijkl';
const technician: Arrival = {
  role: 'host',
  sessionId: SESSION,
  owner: 'user-a',
  instance: 'panel-1',
  issuedAt: 1,
  socketId: 'sock-1',
};
const customer: Arrival = {
  role: 'client',
  sessionId: SESSION,
  owner: 'visit-a',
  instance: 'app-1',
  issuedAt: 1,
  socketId: 'sock-9',
};

let rooms: RoomRegistry;
beforeEach(() => {
  rooms = new RoomRegistry();
});

describe('the technician’s seat', () => {
  it('goes to the owner of the session', () => {
    expect(rooms.take(technician)).toMatchObject({ ok: true, displaced: null });
  });

  it('comes back to the same technician, displacing their previous connection', () => {
    rooms.take(technician);
    expect(rooms.take({ ...technician, socketId: 'sock-2' })).toMatchObject({
      ok: true,
      displaced: { socketId: 'sock-1' },
    });
  });

  it('is refused to anybody else, connected or not', () => {
    const taken = rooms.take(technician);
    const intruder = { ...technician, owner: 'user-b', socketId: 'sock-2' };
    expect(rooms.take(intruder)).toEqual({ ok: false });
    if (taken.ok) {
      taken.seat.away = true;
    }
    expect(rooms.take(intruder)).toEqual({ ok: false });
    expect(rooms.get(SESSION)?.host?.socketId).toBe('sock-1');
  });
});

describe('the customer’s seat', () => {
  it('holds one customer', () => {
    rooms.take(customer);
    expect(rooms.take({ ...customer, owner: 'visit-b', socketId: 'sock-8' })).toEqual({
      ok: false,
    });
  });

  it('comes back to the same customer at any time', () => {
    rooms.take(customer);
    expect(rooms.take({ ...customer, socketId: 'sock-8' }).ok).toBe(true);
  });

  it('is kept while its owner is away, and passes to another once it is empty', () => {
    const taken = rooms.take(customer);
    if (!taken.ok) {
      throw new Error('should have been seated');
    }
    const other = { ...customer, owner: 'visit-b', socketId: 'sock-8' };
    taken.seat.away = true;
    expect(rooms.take(other)).toEqual({ ok: false });
    rooms.vacate(taken.room, taken.seat);
    expect(rooms.take(other)).toMatchObject({ ok: true, displaced: null });
  });
});

describe('emptying a seat', () => {
  it('does nothing once somebody else sits in it', () => {
    const first = rooms.take(customer);
    const second = rooms.take({ ...customer, socketId: 'sock-8' });
    if (!first.ok || !second.ok) {
      throw new Error('both should have been seated');
    }
    expect(rooms.vacate(first.room, first.seat)).toBe(false);
    expect(first.room.client).toBe(second.seat);
    expect(rooms.vacate(first.room, second.seat)).toBe(true);
    expect(first.room.client).toBeNull();
  });

  it('refusing a stranger leaves no empty room behind', () => {
    rooms.take(technician);
    rooms.take({ ...technician, owner: 'user-b' });
    expect(rooms.size).toBe(1);
  });
});

it('each role looks at the other across the table', () => {
  rooms.take(technician);
  const seated = rooms.take(customer);
  if (!seated.ok) {
    throw new Error('should have been seated');
  }
  expect(across(seated.room, 'host')?.socketId).toBe('sock-9');
  expect(across(seated.room, 'client')?.socketId).toBe('sock-1');
});
