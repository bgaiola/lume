/** The link against a real Socket.io server, which is where its subtleties live. */
import { createServer, type Server as HttpServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

import { SIGNALING_EVENTS } from '@lume/protocol';
import { Server, type Socket } from 'socket.io';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { SignalingLink } from '../src/signaling-link';

const waits = { answerMs: 200, reopenMs: 100 };
/** Long enough for another attempt to have happened. */
const quietMs = 400;

let http: HttpServer;
let io: Server;
let port: number;
let arrivals: Socket[];
let link: SignalingLink;
let log: string[];
let seated: string[];

async function listen(on = 0): Promise<void> {
  http = createServer();
  io = new Server(http, { transports: ['websocket', 'polling'] });
  io.on('connection', (socket) => {
    arrivals.push(socket);
    socket.on(SIGNALING_EVENTS.check, (answer: () => void) => answer());
  });
  await new Promise<void>((resolve) => http.listen(on, resolve));
  port = (http.address() as AddressInfo).port;
}

beforeEach(async () => {
  arrivals = [];
  log = [];
  seated = [];
  await listen();
  link = new SignalingLink(
    {
      url: `http://127.0.0.1:${port}`,
      role: 'client',
      token: 'a-token-for-tests',
      sessionCode: 'K7M2P',
    },
    waits,
  );
  link.on('up', () => log.push('up'));
  link.on('down', () => log.push('down'));
  link.on('seated', () => seated.push('yes'));
  link.on('refused', ({ code }) => log.push(code));
});
afterEach(async () => {
  link.close();
  await io.close();
});

async function until(condition: () => boolean, limitMs = 6_000): Promise<void> {
  for (const end = Date.now() + limitMs; Date.now() < end; ) {
    if (condition()) {
      return;
    }
    await wait(20);
  }
  throw new Error(`never happened. Log: ${log.join(', ')}`);
}

it('introduces itself with a name that survives a cut', async () => {
  link.open();
  await until(() => arrivals.length === 1);
  await until(() => seated.length === 1);
  arrivals[0]!.conn.close();
  await until(() => arrivals.length === 2);
  const [first, second] = arrivals.map(({ handshake }) => handshake.auth);
  expect(first).toMatchObject({ role: 'client', sessionCode: 'K7M2P' });
  expect(second!.instance).toBe(first!.instance);
  expect(log).toEqual(['up', 'down', 'up']);
});

it('comes back when the service closed the connection without a reason', async () => {
  link.open();
  await until(() => arrivals.length === 1);
  arrivals[0]!.disconnect(true);
  await until(() => log.filter((line) => line === 'up').length === 2);
});

it('comes back after the service restarts', async () => {
  link.open();
  await until(() => log.includes('up'));
  const same = port;
  await io.close();
  await until(() => log.includes('down'));
  await listen(same);
  await until(() => log.filter((line) => line === 'up').length === 2);
});

it('gives up at once when the answer is final, and only then', async () => {
  let answer = 'INTERNAL';
  let tries = 0;
  io.use((_socket, next) => {
    tries += 1;
    next(Object.assign(new Error('no'), { data: { code: answer } }));
  });
  link.open();
  await until(() => tries === 2);
  expect(log).toEqual([]);
  answer = 'SESSION_ENDED';
  await until(() => log.includes('SESSION_ENDED'));
  const after = tries;
  await wait(quietMs);
  expect(tries).toBe(after);
});

it('is only in once the service has given it the place', async () => {
  io.on('connection', (socket) => {
    // As the service does with whoever finds the place taken.
    socket.removeAllListeners(SIGNALING_EVENTS.check);
    socket.emit(SIGNALING_EVENTS.error, { code: 'SESSION_FULL', message: '' });
    socket.disconnect(true);
  });
  link.open();
  await until(() => log.includes('SESSION_FULL'));
  expect(log).toEqual(['up', 'SESSION_FULL']);
  expect(seated).toEqual([]);
});

it('does not come back after being replaced by another window', async () => {
  link.open();
  await until(() => arrivals.length === 1);
  arrivals[0]!.emit(SIGNALING_EVENTS.error, { code: 'REPLACED', message: '' });
  arrivals[0]!.disconnect(true);
  await until(() => log.includes('REPLACED'));
  await wait(quietMs);
  expect(arrivals).toHaveLength(1);
});

it('replaces a connection that looks alive and is not', async () => {
  link.open();
  await until(() => arrivals.length === 1);
  arrivals[0]!.removeAllListeners(SIGNALING_EVENTS.check);
  link.check();
  await until(() => arrivals.length === 2);
  link.check();
  await wait(quietMs);
  expect(arrivals).toHaveLength(2);
});

it('forgets what was said while it was down', async () => {
  const heard: unknown[] = [];
  io.on('connection', (socket) =>
    socket.onAny((event) => event !== SIGNALING_EVENTS.check && heard.push(event)),
  );
  link.open();
  await until(() => log.includes('up'));
  arrivals[0]!.conn.close();
  await until(() => log.includes('down'));
  link.candidate(null);
  await until(() => log.filter((line) => line === 'up').length === 2);
  link.candidate(null);
  await until(() => heard.length > 0);
  await wait(100);
  expect(heard).toEqual([SIGNALING_EVENTS.ice]);
});

it('drops messages that do not follow the contract', async () => {
  const met: unknown[] = [];
  link.on('joined', (event) => met.push(event));
  link.open();
  await until(() => arrivals.length === 1);
  arrivals[0]!.emit(SIGNALING_EVENTS.peerJoined, { role: 'boss' });
  arrivals[0]!.emit(SIGNALING_EVENTS.peerJoined, {
    role: 'host',
    socketId: 'a',
    sessionId: 'clh1234567890abcdefghijkl',
  });
  await until(() => met.length > 0);
  expect(met).toHaveLength(1);
});
