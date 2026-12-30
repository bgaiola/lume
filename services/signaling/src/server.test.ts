/**
 * The service as its users meet it: real sockets, real tokens, short waits.
 * `old: true` behaves like an application installed before resuming existed.
 */
import { setTimeout as wait } from 'node:timers/promises';

import { SIGNALING_EVENTS, type SignalingRole } from '@lume/protocol';
import jwt from 'jsonwebtoken';
import pino from 'pino';
import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createSignalingServer, type SignalingServer } from './server';

const secret = 'test-secret-test-secret-test-secret-1234';
const webhookSecret = 'webhook-secret-for-tests-only';
const technicianId = 'cltechnician000000000001';
const code = 'K7M2P';
const graceMs = 250;
const emptyRoomMs = 150;

let server: SignalingServer;
let url: string;
let session: string;
let count = 0;
const reportEnded = vi.fn(async (_sessionId: string, _since: Date) => undefined);
const open: Socket[] = [];

beforeEach(async () => {
  reportEnded.mockClear();
  session = `clsession${String(++count).padStart(16, '0')}`;
  server = make();
  url = `http://127.0.0.1:${await server.listen(0)}`;
});
afterEach(async () => {
  open.splice(0).forEach((socket) => socket.disconnect());
  await server.close();
});

function make(): SignalingServer {
  return createSignalingServer(
    {
      nodeEnv: 'test',
      logLevel: 'silent' as never,
      port: 0,
      corsOrigins: [],
      jwtSecret: secret,
      apiBaseUrl: 'http://127.0.0.1:9',
      webhookSecret,
      timings: { graceMs, emptyRoomMs },
      connectionsPerAddress: 12,
      release: 'test',
    },
    pino({ level: 'silent' }),
    { reportEnded },
  );
}

interface Person {
  socket: Socket;
  heard: { event: string; data: Record<string, unknown> }[];
  /** Resolves with the next event of this name that has not been read yet. */
  next(event: string): Promise<Record<string, unknown>>;
}

function token(role: SignalingRole, extra: Record<string, unknown> = {}): string {
  const payload =
    role === 'host'
      ? { sub: technicianId, type: 'session-host', organizationId: null }
      : { sub: 'session-join:x', type: 'session-join', participant: 'participant-one' };
  return jwt.sign({ ...payload, sessionCode: code, sessionId: session, ...extra }, secret, {
    expiresIn: '1h',
  });
}

function join(
  role: SignalingRole,
  {
    old = false,
    instance = `${role}-copy-1`,
    as = token(role),
    ...options
  }: { old?: boolean; instance?: string; as?: string; reconnection?: boolean } = {},
): Person {
  const socket = io(url, {
    transports: ['websocket'],
    reconnectionDelay: 40,
    reconnectionDelayMax: 80,
    forceNew: true,
    auth: { role, token: as, sessionCode: code, ...(old ? {} : { instance }) },
    ...options,
  });
  open.push(socket);
  const heard: Person['heard'] = [];
  socket.onAny((event: string, data: Record<string, unknown>) => heard.push({ event, data }));
  socket.on('connect_error', (error) =>
    heard.push({ event: 'connect_error', data: (error as Error & { data?: never }).data ?? {} }),
  );
  socket.on('disconnect', (reason) => heard.push({ event: 'disconnect', data: { reason } }));
  return {
    socket,
    heard,
    async next(event) {
      for (let i = 0; i < 200; i++) {
        const index = heard.findIndex((item) => item.event === event);
        if (index >= 0) {
          return heard.splice(index, 1)[0]!.data;
        }
        await wait(10);
      }
      throw new Error(`never heard "${event}", only ${JSON.stringify(heard)}`);
    },
  };
}
const connected = ({ socket }: Person): Promise<void> =>
  new Promise((resolve) => {
    if (socket.connected) {
      resolve();
    } else {
      socket.once('connect', resolve);
    }
  });
const cut = (person: Person): void => {
  person.socket.io.engine.close();
};
/** What a browser does by itself with the connections of a page that is not there any more. */
const goAway = ({ socket }: Person): void => {
  const { transport } = socket.io.engine;
  (transport as unknown as { ws: { close: (code: number) => void } }).ws.close(1001);
};
const tell = (id: string, what: string, body: unknown, key = webhookSecret) =>
  fetch(`${url}/internal/sessions/${id}/${what}`, {
    method: 'POST',
    headers: { 'x-lume-signaling-secret': key },
    body: JSON.stringify(body),
  });
const end = (id: string, body: unknown, key?: string) => tell(id, 'end', body, key);
const handOver = (id: string, body: object, key?: string) =>
  tell(id, 'hand-over', { turn: 1, ...body }, key);

it('introduces the two people to each other and to nobody else', async () => {
  const technician = join('host');
  const customer = join('client');
  const seen = await technician.next(SIGNALING_EVENTS.peerJoined);
  expect(seen).toEqual({
    role: 'client',
    socketId: customer.socket.id,
    sessionId: session,
    instance: 'client-copy-1',
    visit: expect.stringMatching(/^[0-9a-f]{16}$/) as string,
  });
  const host = await customer.next(SIGNALING_EVENTS.peerJoined);
  expect(host).toMatchObject({ role: 'host', socketId: technician.socket.id });
  expect(JSON.stringify(host)).not.toContain(technicianId);
});

it('relays negotiation only across the table and stamps who sent it', async () => {
  const technician = join('host');
  const customer = join('client');
  await customer.next(SIGNALING_EVENTS.peerJoined);
  customer.socket.emit(SIGNALING_EVENTS.sdp, {
    to: 'somebody-else',
    from: 'forged',
    description: { type: 'offer', sdp: 'v=0' },
    negotiation: 'n1',
  });
  expect(await technician.next(SIGNALING_EVENTS.sdp)).toEqual({
    to: technician.socket.id,
    from: customer.socket.id,
    description: { type: 'offer', sdp: 'v=0' },
    negotiation: 'n1',
  });
  customer.socket.emit(SIGNALING_EVENTS.ice, { nonsense: true });
  expect(await customer.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'MALFORMED' });
});

it('keeps the seat of somebody whose connection drops, and announces the return', async () => {
  const technician = join('host');
  const customer = join('client');
  const { visit } = await technician.next(SIGNALING_EVENTS.peerJoined);
  cut(customer);
  expect(await technician.next(SIGNALING_EVENTS.peerAway)).toMatchObject({ role: 'client' });
  const back = await technician.next(SIGNALING_EVENTS.peerJoined);
  expect(back).toMatchObject({ instance: 'client-copy-1', socketId: customer.socket.id, visit });
  await wait(graceMs * 1.5);
  expect(technician.heard.map((h) => h.event)).not.toContain(SIGNALING_EVENTS.peerLeft);
  expect(reportEnded).not.toHaveBeenCalled();
});

it('says that somebody left only when the wait is over', async () => {
  const technician = join('host');
  const customer = join('client', { reconnection: false });
  await technician.next(SIGNALING_EVENTS.peerJoined);
  cut(customer);
  await technician.next(SIGNALING_EVENTS.peerAway);
  expect(await technician.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({
    role: 'client',
    reason: 'timeout',
  });
});

it('tells at once when somebody leaves on purpose', async () => {
  const technician = join('host');
  const customer = join('client');
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await connected(customer);
  const started = Date.now();
  customer.socket.disconnect();
  expect(await technician.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({ reason: 'left' });
  expect(Date.now() - started).toBeLessThan(graceMs);
});

it('tells at once when a page goes away without the time to say it', async () => {
  const technician = join('host');
  const customer = join('client', { reconnection: false });
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await connected(customer);
  const started = Date.now();
  goAway(customer);
  expect(await technician.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({ reason: 'left' });
  expect(Date.now() - started).toBeLessThan(graceMs);
  expect(technician.heard.map((h) => h.event)).not.toContain(SIGNALING_EVENTS.peerAway);
});

it('waits for whoever left last to come back, because reloading a page looks like leaving', async () => {
  for (const [first, last] of [
    ['host', 'client'],
    ['client', 'host'],
  ] as const) {
    session += first;
    const [leaves, reloads] = [join(first), join(last)];
    await reloads.next(SIGNALING_EVENTS.peerJoined);
    leaves.socket.disconnect();
    await reloads.next(SIGNALING_EVENTS.peerLeft);
    reloads.socket.disconnect();
    await wait(emptyRoomMs / 3);
    const again = join(last, { instance: `${last}-copy-2` });
    await connected(again);
    await wait(emptyRoomMs * 1.5);
    expect(reportEnded, `${last} came back`).not.toHaveBeenCalled();
    join(first, { instance: `${first}-copy-2` });
    expect(await again.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({ role: first });
  }
});

it('closes a session that nobody came back to, and says since when it was empty', async () => {
  const [technician, customer] = [join('host'), join('client')];
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await connected(customer);
  customer.socket.disconnect();
  await technician.next(SIGNALING_EVENTS.peerLeft);
  technician.socket.disconnect();
  const left = Date.now();
  await vi.waitFor(() => expect(reportEnded).toHaveBeenCalledTimes(1), 2_000);
  expect(Date.now() - left).toBeGreaterThanOrEqual(emptyRoomMs - 20);
  const [id, since] = reportEnded.mock.calls[0]!;
  expect(id).toBe(session);
  expect(Math.abs(since.getTime() - left)).toBeLessThan(100);
  expect(await join('client').next('connect_error')).toEqual({ code: 'SESSION_ENDED' });
});

it('does not carry anything larger than a negotiation needs', async () => {
  const [technician, customer] = [join('host'), join('client')];
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await customer.next(SIGNALING_EVENTS.peerJoined);
  const candidate = (text: string) => ({
    to: '',
    from: '',
    candidate: { candidate: text, sdpMid: '0', sdpMLineIndex: 0 },
  });
  const offer = (sdp: string) => ({ to: '', from: '', description: { type: 'offer', sdp } });
  customer.socket.emit(SIGNALING_EVENTS.ice, candidate('c'.repeat(3_000)));
  expect(await customer.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'MALFORMED' });
  customer.socket.emit(SIGNALING_EVENTS.sdp, offer('v'.repeat(70_000)));
  expect(await customer.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'MALFORMED' });
  expect(technician.heard).toEqual([]);
  // The largest one a browser writes today is a fifth of this.
  customer.socket.emit(SIGNALING_EVENTS.sdp, offer('v'.repeat(60_000)));
  await technician.next(SIGNALING_EVENTS.sdp);
});

it('lets go of whoever sends without end, also when they come back at once', async () => {
  const [technician, customer] = [join('host'), join('client', { reconnection: false })];
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await customer.next(SIGNALING_EVENTS.peerJoined);
  const flood = () => {
    for (let i = 0; i < 40; i++) {
      customer.socket.emit(SIGNALING_EVENTS.sdp, {
        to: '',
        from: '',
        // Three bytes each.
        description: { type: 'offer', sdp: '€'.repeat(20_000) },
      });
    }
  };
  const received = () => technician.heard.filter(({ event }) => event === SIGNALING_EVENTS.sdp);
  flood();
  await customer.next('disconnect');
  await wait(50);
  const taken = received().length;
  expect(taken).toBeGreaterThan(2);
  expect(taken * 60_000).toBeLessThanOrEqual(256 * 1024);
  customer.socket.connect();
  await connected(customer);
  flood();
  await customer.next('disconnect');
  await wait(50);
  expect(received()).toHaveLength(taken);

  // Nor with what nobody here listens to.
  for (let i = 0; i < 500; i++) {
    technician.socket.emit('nonsense', i);
  }
  await technician.next('disconnect');
});

it('takes so many connections from one address, and more once some are gone', async () => {
  const sockets = Array.from({ length: 12 }, (_, i) =>
    join('host', { as: token('host', { sessionId: `${session}n${i}` }) }),
  );
  await Promise.all(sockets.map(connected));
  const late = join('client');
  expect(await late.next('connect_error')).toEqual({});
  await wait(200);
  expect(late.socket.connected).toBe(false);
  sockets[0]!.socket.disconnect();
  // It was already trying again by itself.
  await connected(late);
});

it('treats a dropped older application as gone, because it has given up', async () => {
  const technician = join('host');
  const customer = join('client', { old: true });
  expect(await technician.next(SIGNALING_EVENTS.peerJoined)).not.toHaveProperty('instance');
  cut(customer);
  expect(await technician.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({ role: 'client' });
});

it('does not close a session because the technician left before the customer came', async () => {
  const technician = join('host', { reconnection: false });
  await connected(technician);
  cut(technician);
  await wait(graceMs + 250);
  expect(reportEnded).not.toHaveBeenCalled();
  const again = join('host', { instance: 'host-copy-2' });
  await connected(again);
});

it('closes the session when both have vanished for long enough', async () => {
  const technician = join('host', { reconnection: false });
  const customer = join('client', { reconnection: false });
  await technician.next(SIGNALING_EVENTS.peerJoined);
  cut(technician);
  cut(customer);
  await wait(graceMs / 2);
  expect(reportEnded).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(reportEnded).toHaveBeenCalledTimes(1), 2000);
  const late = join('client');
  expect(await late.next('connect_error')).toEqual({ code: 'SESSION_ENDED' });
});

it('keeps strangers out, also while the customer is away, and lets them in afterwards', async () => {
  const technician = join('host');
  const customer = join('client', { reconnection: false });
  const first = await technician.next(SIGNALING_EVENTS.peerJoined);
  const as = token('client', { participant: 'participant-two' });
  const present = join('client', { as, instance: 'client-copy-2' });
  expect(await present.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'SESSION_FULL' });
  cut(customer);
  await technician.next(SIGNALING_EVENTS.peerAway);
  const absent = join('client', { as, instance: 'client-copy-3' });
  expect(await absent.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'SESSION_FULL' });
  await technician.next(SIGNALING_EVENTS.peerLeft);
  join('client', { as, instance: 'client-copy-4' });
  const second = await technician.next(SIGNALING_EVENTS.peerJoined);
  // The technician is told that this is not the person who was here before.
  expect(second.visit).not.toBe(first.visit);
});

it('lets the same customer in again even if the server has not noticed the drop', async () => {
  const technician = join('host');
  const customer = join('client');
  await technician.next(SIGNALING_EVENTS.peerJoined);
  const reloaded = join('client', { instance: 'client-copy-2' });
  expect(await customer.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'REPLACED' });
  expect(await technician.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({
    socketId: reloaded.socket.id,
    instance: 'client-copy-2',
  });
  await wait(graceMs * 1.5);
  expect(technician.heard).toEqual([]);
});

it('refuses another technician even with a token of their own for the same session', async () => {
  const technician = join('host');
  await connected(technician);
  const intruder = join('host', { as: token('host', { sub: 'clintruder00000000000001' }) });
  expect(await intruder.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'SESSION_FULL' });
  await wait(50);
  expect(technician.heard).toEqual([]);
});

it('tells a refused connection why, in a form the browser receives', async () => {
  const forged = join('client', { as: jwt.sign({ type: 'session-join' }, 'another secret') });
  expect(await forged.next('connect_error')).toEqual({ code: 'INVALID_TOKEN' });
  const otherCode = join('client', { as: token('client', { sessionCode: 'AAAAA' }) });
  expect(await otherCode.next('connect_error')).toEqual({ code: 'INVALID_SESSION' });
});

it('ends a session for everybody when the API says so, and keeps it ended', async () => {
  const technician = join('host');
  const customer = join('client', { old: true });
  await technician.next(SIGNALING_EVENTS.peerJoined);
  expect((await end(session, { reason: 'technician' }, 'wrong secret')).status).toBe(401);
  expect((await end(session, { reason: 'whatever' })).status).toBe(400);
  expect((await end(session, { reason: 'technician' })).status).toBe(200);
  expect(await technician.next(SIGNALING_EVENTS.sessionEnded)).toEqual({ reason: 'technician' });
  // The older application shows its ordinary "the technician has left" screen.
  expect(await customer.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({ role: 'host' });
  await technician.next('disconnect');
  const back = join('client');
  expect(await back.next('connect_error')).toEqual({ code: 'SESSION_ENDED' });
  expect(reportEnded).not.toHaveBeenCalled();
});

it('tells whoever comes back from a cut that the other one left meanwhile', async () => {
  for (const [stays, goes] of [
    ['host', 'client'],
    ['client', 'host'],
  ] as const) {
    session += goes;
    const waiting = join(stays, { reconnection: false });
    const leaving = join(goes);
    await waiting.next(SIGNALING_EVENTS.peerJoined);
    cut(waiting);
    await leaving.next(SIGNALING_EVENTS.peerAway);
    leaving.socket.disconnect();
    await wait(50);
    waiting.socket.connect();
    expect(await waiting.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({
      role: goes,
      reason: 'left',
    });
    // Once is enough, and somebody new has nothing to hear about it.
    cut(waiting);
    waiting.socket.connect();
    await wait(50);
    expect(waiting.heard.map((h) => h.event)).not.toContain(SIGNALING_EVENTS.peerLeft);
  }
});

it('says that both had vanished to whoever comes back first', async () => {
  const technician = join('host', { reconnection: false });
  const customer = join('client', { reconnection: false });
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await customer.next(SIGNALING_EVENTS.peerJoined);
  cut(technician);
  cut(customer);
  await wait(graceMs + 40);
  technician.socket.connect();
  // The picture may still be arriving directly: this is not a goodbye.
  expect(await technician.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({
    role: 'client',
    reason: 'timeout',
  });
});

it('gives the seat of the technician to a colleague, and not back to the former', async () => {
  const colleagueId = 'clcolleague0000000000001';
  const technician = join('host');
  const customer = join('client');
  const first = await customer.next(SIGNALING_EVENTS.peerJoined);
  await technician.next(SIGNALING_EVENTS.peerJoined);
  expect((await handOver(session, { to: colleagueId }, 'wrong secret')).status).toBe(401);
  expect((await handOver(session, { to: 'nobody' })).status).toBe(400);
  expect(technician.heard).toEqual([]);

  expect((await handOver(session, { to: colleagueId })).status).toBe(200);
  expect(await technician.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'HANDED_OVER' });
  await technician.next('disconnect');
  expect(await customer.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({
    role: 'host',
    reason: 'handed-over',
  });
  const back = join('host', { instance: 'host-copy-2' });
  expect(await back.next('connect_error')).toEqual({ code: 'HANDED_OVER' });

  join('host', { as: token('host', { sub: colleagueId }), instance: 'host-copy-3' });
  const second = await customer.next(SIGNALING_EVENTS.peerJoined);
  expect(second).toMatchObject({ role: 'host', instance: 'host-copy-3' });
  expect(second.visit).not.toBe(first.visit);
  expect(reportEnded).not.toHaveBeenCalled();
});

it('hands over a session whose technician or customer is away, or that nobody has opened', async () => {
  const colleagueId = 'clcolleague0000000000001';
  const colleague = () => join('host', { as: token('host', { sub: colleagueId }) });
  expect((await handOver(session, { to: colleagueId })).status).toBe(200);
  expect(await join('host').next('connect_error')).toEqual({ code: 'HANDED_OVER' });
  await connected(colleague());

  session += 'b';
  const technician = join('host', { reconnection: false });
  const customer = join('client', { reconnection: false });
  await technician.next(SIGNALING_EVENTS.peerJoined);
  cut(technician);
  await customer.next(SIGNALING_EVENTS.peerAway);
  cut(customer);
  await wait(30);
  await handOver(session, { to: colleagueId });
  // Its seat is not kept for them any more, and the colleague does not have to wait.
  const now = colleague();
  await connected(now);
  customer.socket.connect();
  expect(await now.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({ role: 'client' });
  await wait(graceMs + 200);
  expect(reportEnded).not.toHaveBeenCalled();
});

it('seats whoever has the token of the latest turn, also when word of it did not arrive', async () => {
  const later = Math.floor(Date.now() / 1000) + 60;
  const of = (who: string, turn: number) =>
    // However late somebody asks for a token, it is from the turn they had.
    token('host', { sub: who, turn, ...(who === marta ? { iat: later } : {}) });
  const [marta, pedro, nuria] = [
    technicianId,
    'clpedro00000000000000001',
    'clnuria00000000000000001',
  ];
  const kept = async (who: string, turn: number, instance: string) =>
    expect(await join('host', { as: of(who, turn), instance }).next('connect_error')).toEqual({
      code: 'HANDED_OVER',
    });

  const technician = join('host', { as: of(marta, 0) });
  const customer = join('client');
  await technician.next(SIGNALING_EVENTS.peerJoined);
  const first = await customer.next(SIGNALING_EVENTS.peerJoined);
  // The API only gives a token to whoever attends, so a later turn says who that is.
  const second = join('host', { as: of(pedro, 1), instance: 'host-copy-2' });
  expect(await technician.next(SIGNALING_EVENTS.error)).toMatchObject({ code: 'HANDED_OVER' });
  expect(await customer.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({ reason: 'handed-over' });
  expect((await customer.next(SIGNALING_EVENTS.peerJoined)).visit).not.toBe(first.visit);
  await kept(marta, 0, 'host-copy-3');
  // Not even with the seat free.
  await connected(second);
  second.socket.disconnect();
  expect(await customer.next(SIGNALING_EVENTS.peerLeft)).toMatchObject({ reason: 'left' });
  await kept(marta, 0, 'host-copy-4');

  // Back to the first one, who still has their token, and on to a third.
  await handOver(session, { to: marta, turn: 2 });
  await connected(join('host', { as: of(marta, 0), instance: 'host-copy-5' }));
  await kept(pedro, 1, 'host-copy-6');
  await connected(join('host', { as: of(nuria, 3), instance: 'host-copy-7' }));
  await kept(marta, 2, 'host-copy-8');
  // Word of an earlier handover that took its time changes nothing.
  expect((await handOver(session, { to: pedro, turn: 1 })).status).toBe(200);
  await kept(pedro, 1, 'host-copy-9');
  await connected(join('host', { as: of(nuria, 3), instance: 'host-copy-7' }));
});

it('changes nothing when a session is handed over to whoever has it', async () => {
  const technician = join('host');
  const customer = join('client');
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await customer.next(SIGNALING_EVENTS.peerJoined);
  expect((await handOver(session, { to: technicianId })).status).toBe(200);
  await wait(50);
  expect([technician.heard, customer.heard]).toEqual([[], []]);
});

it('gets everybody back after a restart, without telling anyone that they left', async () => {
  const technician = join('host');
  const customer = join('client');
  await technician.next(SIGNALING_EVENTS.peerJoined);
  await customer.next(SIGNALING_EVENTS.peerJoined);
  const port = Number(new URL(url).port);
  await server.close();
  await technician.next('disconnect');
  server = make();
  await server.listen(port);
  expect(await technician.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({
    instance: 'client-copy-1',
  });
  expect(await customer.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({
    instance: 'host-copy-1',
  });
  expect(technician.heard.map((h) => h.event)).not.toContain(SIGNALING_EVENTS.peerLeft);
  expect(reportEnded).not.toHaveBeenCalled();
});

it('cuts off somebody who floods the relay', async () => {
  const technician = join('host', { reconnection: false });
  const customer = join('client', { reconnection: false });
  await customer.next(SIGNALING_EVENTS.peerJoined);
  for (let i = 0; i < 500; i++) {
    customer.socket.emit(SIGNALING_EVENTS.ice, { to: 'x', from: 'x', candidate: null });
  }
  await customer.next('disconnect');
  expect(
    technician.heard.filter((h) => h.event === SIGNALING_EVENTS.ice).length,
  ).toBeLessThanOrEqual(400);
});

it('answers when a client asks whether the connection is alive', async () => {
  const technician = join('host');
  await connected(technician);
  await technician.socket.timeout(500).emitWithAck(SIGNALING_EVENTS.check);
  technician.socket.emit(SIGNALING_EVENTS.check, 'not a function');
  await technician.socket.timeout(500).emitWithAck(SIGNALING_EVENTS.check);
});

it('answers the health check and nothing else', async () => {
  const health = await fetch(`${url}/health`);
  expect(await health.json()).toMatchObject({ status: 'ok', release: 'test' });
  expect((await fetch(`${url}/`)).status).toBe(404);
});
