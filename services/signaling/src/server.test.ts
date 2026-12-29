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

let server: SignalingServer;
let url: string;
let session: string;
let count = 0;
const reportEnded = vi.fn(async () => undefined);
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
      timings: { graceMs, emptyRoomMs: 150 },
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
const end = (id: string, body: unknown, key = webhookSecret) =>
  fetch(`${url}/internal/sessions/${id}/end`, {
    method: 'POST',
    headers: { 'x-lume-signaling-secret': key },
    body: JSON.stringify(body),
  });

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
  technician.socket.disconnect();
  await vi.waitFor(() => expect(reportEnded).toHaveBeenCalledWith(session));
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
  expect(await technician.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({ instance: 'client-copy-1' });
  expect(await customer.next(SIGNALING_EVENTS.peerJoined)).toMatchObject({ instance: 'host-copy-1' });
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
  expect(technician.heard.filter((h) => h.event === SIGNALING_EVENTS.ice).length).toBeLessThanOrEqual(400);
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
