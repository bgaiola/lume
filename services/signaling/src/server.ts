import { timingSafeEqual } from 'node:crypto';
import { type EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { type AddressInfo } from 'node:net';

import {
  cuidSchema,
  sessionEndedEventSchema,
  sessionHandedOverSchema,
  type SignalingErrorEvent,
} from '@lume/protocol';
import { type Logger } from 'pino';
import { Server } from 'socket.io';

import { authenticatePeer, SignalingAuthError } from './auth';
import { type SignalingConfig } from './config';
import { Crowd } from './crowd';
import { SessionPresence, type SignalingIo } from './handlers';
import { RoomRegistry } from './rooms';
import { type SessionReporter } from './session-reporter';

export interface SignalingServer {
  readonly http: HttpServer;
  /** Resolves with the port in use. */
  listen(port: number): Promise<number>;
  close(): Promise<void>;
}

/**
 * The whole service without the process around it, so the tests run the same
 * server production does.
 */
export function createSignalingServer(
  config: SignalingConfig,
  log: Logger,
  reporter: SessionReporter,
): SignalingServer {
  const rooms = new RoomRegistry();
  const startedAt = Date.now();

  const http = createServer((req, res) => {
    const answer = (status: number, body?: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') {
      answer(200, {
        status: 'ok',
        service: 'lume-signaling',
        release: config.release,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        timestamp: new Date().toISOString(),
      });
      return;
    }
    const order = /^\/internal\/sessions\/([a-z0-9]+)\/(end|hand-over)$/i.exec(req.url ?? '');
    if (req.method === 'POST' && order) {
      if (!sameSecret(req.headers['x-lume-signaling-secret'], config.webhookSecret)) {
        answer(401);
        return;
      }
      void readJson(req).then(
        (body) => answer(...obey(order[1] ?? '', order[2] ?? '', body)),
        () => answer(400),
      );
      return;
    }
    answer(404);
  });

  const crowd = new Crowd(config.connectionsPerAddress);
  const io: SignalingIo = new Server(http, {
    cors: { origin: config.corsOrigins, credentials: true },
    transports: ['websocket', 'polling'],
    serveClient: false,
    // Negotiation messages are a few kilobytes. Nothing larger belongs here.
    maxHttpBufferSize: 100 * 1024,
    allowRequest: (req, decide) => decide(null, crowd.hasRoomFor(req)),
    // A cable pulled out leaves no trace on the wire. These decide how soon
    // the other person is told.
    pingInterval: 10_000,
    pingTimeout: 8_000,
    connectTimeout: 10_000,
  });
  io.engine.on('connection', (connection: { request: IncomingMessage } & EventEmitter) => {
    connection.once('close', crowd.enter(connection.request));
  });
  const presence = new SessionPresence(
    io,
    rooms,
    log.child({ component: 'presence' }),
    reporter,
    config.timings,
  );

  /** What the API orders about a session. Repeating an order changes nothing. */
  function obey(id: string, what: string, body: unknown): [status: number, body?: unknown] {
    const sessionId = cuidSchema.safeParse(id);
    const ended = sessionEndedEventSchema.safeParse(body);
    const handedOver = sessionHandedOverSchema.safeParse(body);
    if (sessionId.success && what === 'end' && ended.success) {
      presence.end(sessionId.data, ended.data.reason);
    } else if (sessionId.success && what === 'hand-over' && handedOver.success) {
      presence.handOver(sessionId.data, handedOver.data.to, handedOver.data.turn);
    } else {
      return [400];
    }
    return [200, { ok: true }];
  }

  io.use((socket, next) => {
    try {
      const peer = authenticatePeer(socket.handshake.auth, config.jwtSecret);
      const reason = presence.refusalOf(peer);
      if (reason) {
        next(refusal(reason, 'this session is over for whoever has this token'));
        return;
      }
      socket.data.peer = peer;
      next();
    } catch (e) {
      if (e instanceof SignalingAuthError) {
        log.warn({ code: e.code, reason: e.message }, 'refused a connection');
        next(refusal(e.code, e.message));
        return;
      }
      log.error({ err: e }, 'unexpected error during handshake');
      next(refusal('INTERNAL', 'internal signaling error'));
    }
  });
  io.on('connection', (socket) => presence.welcome(socket));

  return {
    http,
    listen: (port) =>
      new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(port, () => {
          http.off('error', reject);
          resolve((http.address() as AddressInfo).port);
        });
      }),
    async close() {
      presence.shutdown();
      await io.close();
    },
  };
}

/**
 * Socket.io delivers `message` and `data` of a middleware error, and nothing
 * else. The code travels in `data`: in `name` it never left the server.
 */
function refusal(code: SignalingErrorEvent['code'], message: string): Error {
  return Object.assign(new Error(message), { data: { code } });
}

function sameSecret(given: string | string[] | undefined, expected: string): boolean {
  if (typeof given !== 'string') {
    return false;
  }
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > 1024) {
      throw new Error('body too large');
    }
  }
  return JSON.parse(text);
}
