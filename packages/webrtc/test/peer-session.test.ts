/**
 * How the two ends behave when things go wrong, with the browser's WebRTC and
 * the service replaced by puppets. The real ones are used in `scripts/e2e`.
 */
import { type SdpMessage } from '@lume/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LumeClient } from '../src/lume-client';
import { LumeHost } from '../src/lume-host';
import { type SignalingLink } from '../src/signaling-link';

type Handler = (payload: unknown) => void;
class FakeLink {
  static last: FakeLink;
  connected = false;
  closed = false;
  readonly described: { type: string; restart: boolean; negotiation?: string }[] = [];
  readonly check = vi.fn();
  private readonly handlers = new Map<string, Handler>();
  constructor() {
    FakeLink.last = this;
  }
  on(event: string, handler: Handler): void {
    this.handlers.set(event, handler);
  }
  open(): void {}
  close(): void {
    this.closed = true;
    this.connected = false;
  }
  describe(description: { type: string; sdp: string }, negotiation?: string): void {
    this.described.push({
      type: description.type,
      restart: description.sdp.includes('restart'),
      negotiation,
    });
  }
  candidate(): void {}
  hear(event: string, payload?: unknown): void {
    if (event === 'up' || event === 'down') {
      this.connected = event === 'up';
    }
    this.handlers.get(event)?.(payload);
  }
}
vi.mock('../src/signaling-link', () => ({
  get SignalingLink() {
    return FakeLink as unknown as typeof SignalingLink;
  },
}));

class FakeSender {
  track: unknown = null;
  replaceTrack = vi.fn(async (track: unknown) => {
    this.track = track;
  });
  getParameters = () => ({ encodings: [{}] });
  setParameters = async () => undefined;
}
class FakePeer {
  static all: FakePeer[] = [];
  static refuseOffers = false;
  /** How long each step takes. */
  static stepMs = 0;
  connectionState = 'new';
  signalingState = 'stable';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: unknown = null;
  onconnectionstatechange: (() => void) | null = null;
  readonly candidates: unknown[] = [];
  readonly senders: FakeSender[] = [];
  readonly transceivers: {
    sender: FakeSender;
    receiver: { track: { kind: string } };
    direction: string;
  }[] = [];
  constructor() {
    FakePeer.all.push(this);
  }
  createDataChannel = (label: string) => ({ label });
  addTransceiver(kind: string, { direction }: { direction: string }) {
    const sender = new FakeSender();
    this.senders.push(sender);
    const transceiver = { sender, receiver: { track: { kind } }, direction };
    this.transceivers.push(transceiver);
    return transceiver;
  }
  getTransceivers = () => this.transceivers;
  getStats = async () => new Map();
  /** As in every browser, what was under way when it closed is never answered. */
  private async takeTime(): Promise<void> {
    if (FakePeer.stepMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, FakePeer.stepMs));
    }
    if (this.connectionState === 'closed') {
      await new Promise(() => undefined);
    }
  }
  createOffer = async ({ iceRestart }: { iceRestart?: boolean } = {}) => {
    await this.takeTime();
    return { type: 'offer', sdp: iceRestart ? 'restart' : 'first' };
  };
  createAnswer = async () => {
    await this.takeTime();
    return { type: 'answer', sdp: '' };
  };
  setLocalDescription = async (description: { type: string; sdp: string }) => {
    await this.takeTime();
    this.localDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
  };
  setRemoteDescription = async (description: { type: string }) => {
    await this.takeTime();
    if (FakePeer.refuseOffers && description.type === 'offer') {
      FakePeer.refuseOffers = false;
      throw new Error('does not fit');
    }
    this.remoteDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
  };
  addIceCandidate = async (candidate: unknown) => {
    this.candidates.push(candidate);
  };
  close = () => {
    this.connectionState = 'closed';
  };
  become(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

const options = { signalingUrl: 'http://x', token: 't', sessionCode: 'K7M2P', iceServers: [] };
const other = (role: 'host' | 'client', instance: string | undefined, socketId = 's1') => ({
  role,
  socketId,
  sessionId: 'x',
  instance,
  visit: 'v',
});
const flush = () => vi.advanceTimersByTimeAsync(0);
const peer = () => FakePeer.all.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  FakePeer.all = [];
  FakePeer.refuseOffers = false;
  FakePeer.stepMs = 0;
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('RTCRtpSender', class {});
  vi.stubGlobal('RTCRtpReceiver', class {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the customer’s end', () => {
  async function connected() {
    const client = new LumeClient(options);
    const link = FakeLink.last;
    const ends: string[] = [];
    const states: string[] = [];
    client.on('disconnect', ({ reason }) => ends.push(reason));
    client.on('stateChange', ({ state }) => states.push(state));
    client.connect();
    link.hear('up');
    link.hear('seated');
    link.hear('joined', other('host', 'panel-1'));
    await flush();
    answer(link);
    await flush();
    peer().become('connected');
    return { client, link, ends, states };
  }
  function answer(link: FakeLink, negotiation = link.described.at(-1)?.negotiation): void {
    const message: SdpMessage = {
      to: '',
      from: 's1',
      description: { type: 'answer', sdp: '' },
      negotiation,
    };
    link.hear('description', message);
  }

  it('tells the interface where it is at each moment', async () => {
    const { states } = await connected();
    expect(states).toEqual(['signaling-connecting', 'awaiting-peer', 'negotiating', 'connected']);
  });

  it('leaves alone a direct connection that works when only the service drops', async () => {
    const { client, link } = await connected();
    link.hear('down');
    expect(client.currentState).toBe('connected');
    link.hear('up');
    link.hear('joined', other('host', 'panel-1', 's2'));
    await flush();
    expect(FakePeer.all).toHaveLength(1);
    expect(link.described).toHaveLength(1);
  });

  it('repairs the direct connection without replacing it', async () => {
    const { client, link } = await connected();
    peer().become('disconnected');
    expect(client.currentState).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_600);
    expect(link.check).toHaveBeenCalled();
    expect(link.described.at(-1)).toMatchObject({ type: 'offer', restart: true });
    expect(FakePeer.all).toHaveLength(1);
    answer(link);
    peer().become('connected');
    expect(client.currentState).toBe('connected');
    const { length } = link.described;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(link.described).toHaveLength(length);
  });

  it('keeps trying while there is no answer, and waits for the other to come back', async () => {
    const { link } = await connected();
    peer().become('failed');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(link.described.length).toBeGreaterThanOrEqual(3);
    link.hear('away', {});
    const { length } = link.described;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(link.described).toHaveLength(length);
    link.hear('joined', other('host', 'panel-1', 's2'));
    await flush();
    expect(link.described).toHaveLength(length + 1);
  });

  it('ignores the answer to an offer already replaced', async () => {
    const { link } = await connected();
    peer().become('failed');
    await flush();
    const late = link.described.at(-1)?.negotiation;
    await vi.advanceTimersByTimeAsync(8_100);
    expect(link.described.at(-1)?.negotiation).not.toBe(late);
    answer(link, late);
    await flush();
    expect(peer().signalingState).toBe('have-local-offer');
    answer(link);
    await flush();
    expect(peer().signalingState).toBe('stable');
  });

  it('builds a new connection when the technician reloaded the page', async () => {
    const { client, link } = await connected();
    const channels = vi.fn();
    client.on('assistance', channels);
    link.hear('away', {});
    link.hear('joined', other('host', 'panel-2', 's2'));
    await flush();
    expect(FakePeer.all).toHaveLength(2);
    expect(FakePeer.all[0]?.connectionState).toBe('closed');
    expect(link.described.at(-1)).toMatchObject({ type: 'offer', restart: false });
    expect(channels).toHaveBeenCalledTimes(1);
  });

  it.each([5, 15, 25])(
    'builds it as well when they reload %i ms into the negotiation',
    async (moment) => {
      FakePeer.stepMs = 10;
      const client = new LumeClient(options);
      const link = FakeLink.last;
      client.connect();
      link.hear('up');
      link.hear('joined', other('host', 'panel-1'));
      if (moment > 20) {
        await vi.advanceTimersByTimeAsync(20);
        answer(link);
        await vi.advanceTimersByTimeAsync(moment - 20);
      } else {
        await vi.advanceTimersByTimeAsync(moment);
      }
      const { length } = link.described;
      link.hear('joined', other('host', 'panel-2', 's2'));
      link.hear('candidate', { to: '', from: '', candidate: { candidate: 'a' } });
      await vi.advanceTimersByTimeAsync(50);
      expect(link.described).toHaveLength(length + 1);
      answer(link);
      await vi.advanceTimersByTimeAsync(50);
      expect(peer().signalingState).toBe('stable');
      expect(peer().candidates).toEqual([{ candidate: 'a' }]);
    },
  );

  it('keeps showing the same picture and the same microphone on the new one', async () => {
    const { client, link } = await connected();
    const track = { kind: 'video' };
    const microphone = { kind: 'audio' };
    await client.setPicture({ getVideoTracks: () => [track] } as unknown as MediaStream);
    await client.setMicrophone(microphone as unknown as MediaStreamTrack);
    link.hear('joined', other('host', 'panel-2', 's2'));
    await flush();
    expect(peer().senders.map((sender) => sender.track)).toEqual([track, microphone]);
    await client.setPicture(null);
    expect(peer().senders[0]?.track).toBeNull();
  });

  it('holds candidates that arrive before the answer they belong to', async () => {
    const client = new LumeClient(options);
    const link = FakeLink.last;
    client.connect();
    link.hear('up');
    link.hear('joined', other('host', 'panel-1'));
    await flush();
    link.hear('candidate', { to: '', from: '', candidate: { candidate: 'a' } });
    await flush();
    expect(peer().candidates).toEqual([]);
    answer(link);
    await flush();
    expect(peer().candidates).toEqual([{ candidate: 'a' }]);
  });

  it('waits for the next technician when the first one hands the session over', async () => {
    const { client, link, ends, states } = await connected();
    const seen: unknown[] = [];
    client.on('presence', (event) => seen.push(event));
    link.hear('left', { role: 'host', socketId: 's1', reason: 'handed-over' });
    expect(peer().connectionState).toBe('closed');
    expect(states.at(-1)).toBe('awaiting-peer');
    link.hear('joined', { ...other('host', 'panel-2', 's2'), visit: 'w' });
    expect(FakePeer.all).toHaveLength(2);
    expect(seen).toEqual([
      { presence: 'changing', visit: null },
      { presence: 'here', visit: 'w' },
    ]);
    expect(ends).toEqual([]);
  });

  it('notices another technician even when it missed the change', async () => {
    const { client, link } = await connected();
    const seen: unknown[] = [];
    client.on('presence', (event) => seen.push(event));
    link.hear('down');
    link.hear('up');
    link.hear('joined', other('host', 'panel-1', 's2'));
    expect(seen).toEqual([]);
    link.hear('down');
    link.hear('up');
    link.hear('joined', { ...other('host', 'panel-9', 's3'), visit: 'w' });
    expect(seen).toEqual([{ presence: 'here', visit: 'w' }]);
  });

  it('does not believe that somebody is there when the service no longer knows them', async () => {
    const { client, link } = await connected();
    const seen: string[] = [];
    client.on('presence', ({ presence }) => seen.push(presence));
    // The service has started again. Whoever is there says so in a moment.
    link.hear('down');
    link.hear('up');
    link.hear('seated');
    expect(seen).toEqual(['away']);
    expect(client.currentState, 'nothing has happened to the direct one').toBe('connected');
    link.hear('joined', other('host', 'panel-1', 's2'));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(seen).toEqual(['away', 'here']);

    link.hear('down');
    link.hear('up');
    link.hear('seated');
    await vi.advanceTimersByTimeAsync(89_000);
    expect(client.currentPresence).toBe('away');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(client.currentPresence).toBe('absent');
    expect(client.currentState).toBe('connected');
    peer().become('failed');
    expect(client.currentState).toBe('awaiting-peer');
  });

  it('believes what the service says while it comes back', async () => {
    const { client, link } = await connected();
    for (const event of ['away', 'joined'] as const) {
      link.hear('down');
      link.hear('up');
      link.hear(event, event === 'away' ? {} : other('host', 'panel-1', 's3'));
      link.hear('seated');
      expect(client.currentPresence).toBe(event === 'away' ? 'away' : 'here');
    }
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(client.currentPresence).toBe('here');
  });

  it('knows when there is nobody left to hear or see anything', async () => {
    const { client, link } = await connected();
    expect(client.alone).toBe(false);
    link.hear('left', { reason: 'timeout' });
    expect(client.alone, 'the direct connection may still be working').toBe(false);
    peer().become('failed');
    expect(client.alone).toBe(true);
    link.hear('joined', other('host', 'panel-1', 's2'));
    expect(client.alone).toBe(false);
    link.hear('away', {});
    expect(client.alone, 'back in a moment').toBe(false);
    link.hear('left', { reason: 'handed-over' });
    expect(client.alone).toBe(true);
  });

  it('waits ten minutes for a technician who vanished, and not forever', async () => {
    const { ends, link } = await connected();
    link.hear('left', { reason: 'timeout' });
    peer().become('failed');
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(ends).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(ends).toEqual(['host-left']);
  });

  it('waits as long as needed for a technician who has not arrived yet', async () => {
    const client = new LumeClient(options);
    const ends = vi.fn();
    client.on('disconnect', ends);
    client.connect();
    FakeLink.last.hear('up');
    expect(client.currentState, 'nobody has let them in yet').toBe('signaling-connecting');
    FakeLink.last.hear('seated');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(ends).not.toHaveBeenCalled();
    expect(client.currentState).toBe('awaiting-peer');
  });

  it.each([
    ['ended', { reason: 'technician' }, 'ended'],
    ['ended', { reason: 'expired' }, 'expired'],
    ['refused', { code: 'SESSION_ENDED' }, 'ended'],
    ['refused', { code: 'SESSION_FULL' }, 'busy'],
    ['refused', { code: 'REPLACED' }, 'replaced'],
    ['refused', { code: 'INVALID_TOKEN' }, 'refused'],
  ])('%s %j ends as %s', async (event, payload, reason) => {
    const { client, link, ends } = await connected();
    link.hear(event, payload);
    expect(ends).toEqual([reason]);
    expect(client.currentState).toBe('closed');
    expect(FakePeer.all[0]?.connectionState).toBe('closed');
    expect(link.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(ends).toHaveLength(1);
  });
});

describe('the technician’s end', () => {
  function setUp() {
    const host = new LumeHost(options);
    const link = FakeLink.last;
    host.connect();
    link.hear('up');
    return { host, link };
  }
  const offer = (link: FakeLink, negotiation = 'n1') =>
    link.hear('description', {
      to: '',
      from: 's1',
      description: { type: 'offer', sdp: '' },
      negotiation,
    });

  it('answers naming the offer it answers', async () => {
    const { link } = setUp();
    link.hear('joined', other('client', 'app-1'));
    offer(link, 'n7');
    await flush();
    expect(link.described).toEqual([{ type: 'answer', restart: false, negotiation: 'n7' }]);
  });

  it('keeps the connection when the same customer comes back', async () => {
    const { host, link } = setUp();
    link.hear('joined', other('client', 'app-1'));
    peer().become('connected');
    link.hear('away', {});
    expect(host.currentState).toBe('connected');
    link.hear('left', { reason: 'timeout' });
    expect(host.currentState).toBe('connected');
    link.hear('joined', other('client', 'app-1', 's9'));
    expect(FakePeer.all).toHaveLength(1);
  });

  it('starts over with a customer who opened the page again', () => {
    const { link } = setUp();
    link.hear('joined', other('client', 'app-1'));
    link.hear('joined', other('client', 'app-2'));
    expect(FakePeer.all).toHaveLength(2);
    expect(FakePeer.all[0]?.connectionState).toBe('closed');
  });

  it.each([5, 15, 25, 35])(
    'answers them as well when they do it %i ms into the negotiation',
    async (moment) => {
      FakePeer.stepMs = 10;
      const { link } = setUp();
      link.hear('joined', other('client', 'app-1'));
      offer(link, 'n1');
      await vi.advanceTimersByTimeAsync(moment);
      link.hear('joined', other('client', 'app-2', 's2'));
      link.hear('candidate', { to: '', from: '', candidate: { candidate: 'a' } });
      offer(link, 'n2');
      await vi.advanceTimersByTimeAsync(100);
      expect(link.described.at(-1)).toMatchObject({ type: 'answer', negotiation: 'n2' });
      expect(peer().candidates).toEqual([{ candidate: 'a' }]);
    },
  );

  it('is over for whoever has handed the session over', () => {
    const { host, link } = setUp();
    const ends: string[] = [];
    host.on('disconnect', ({ reason }) => ends.push(reason));
    link.hear('refused', { code: 'HANDED_OVER' });
    expect(ends).toEqual(['handed-over']);
  });

  it('goes back to waiting when the customer leaves', () => {
    const { host, link } = setUp();
    const pictures = vi.fn();
    host.on('picture', pictures);
    link.hear('joined', other('client', 'app-1'));
    peer().become('connected');
    link.hear('left', { reason: 'left' });
    expect(host.currentState).toBe('awaiting-peer');
    expect(peer().connectionState).toBe('closed');
    expect(pictures).toHaveBeenLastCalledWith({ stream: null });
  });

  it('starts over by itself when the customer’s connection no longer fits', async () => {
    const { link } = setUp();
    link.hear('joined', other('client', 'app-1'));
    FakePeer.refuseOffers = true;
    offer(link);
    await flush();
    expect(FakePeer.all).toHaveLength(2);
    expect(link.described).toHaveLength(1);
  });

  it('tells apart an older application by its connection', () => {
    const { link } = setUp();
    link.hear('joined', other('client', undefined, 's1'));
    link.hear('joined', other('client', undefined, 's1'));
    expect(FakePeer.all).toHaveLength(1);
    link.hear('joined', other('client', undefined, 's2'));
    expect(FakePeer.all).toHaveLength(2);
  });
});
