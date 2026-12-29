import { fileSizeLimit } from '@lume/protocol';
import { describe, expect, it, vi } from 'vitest';

import { browserSink, FileExchange, type FileSink } from '../src/file-exchange';

import { channelPair, type FakeChannel } from './fakes';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000; i++) {
    if (condition()) {
      return;
    }
    await tick();
  }
  throw new Error('never happened');
}

function bytes(size: number, seed = 7): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (x * 1_103_515_245 + 12_345) & 0x7fffffff;
    out[i] = x & 0xff;
  }
  return out;
}

function setUp(sink?: () => FileSink, acceptAlone?: () => boolean) {
  const received: Blob[] = [];
  const openSink = vi.fn(async () => sink?.() ?? browserSink((file) => received.push(file)));
  const technician = new FileExchange({ openSink: async () => browserSink(() => undefined) });
  const customer = new FileExchange({ openSink, acceptAlone });
  const [a, b] = channelPair();
  technician.attach({ channel: a, visit: null });
  customer.attach({ channel: b, visit: null });
  const out = (i = 0) => technician.getState().transfers[i]!;
  const into = (i = 0) => customer.getState().transfers[i]!;
  return {
    technician,
    customer,
    a: a as FakeChannel,
    b: b as FakeChannel,
    received,
    openSink,
    out,
    into,
  };
}

it('moves a file bit by bit, exactly as it was', async () => {
  const { technician, customer, received, openSink, out, into } = setUp();
  const content = bytes(3 * 1024 * 1024 + 123);
  technician.offer([new File([content], 'plano cocina.dxf')]);
  await until(() => into()?.state === 'asking');
  expect(openSink).not.toHaveBeenCalled();
  expect(into()).toMatchObject({ name: 'plano cocina.dxf', size: content.length, risky: false });
  await customer.accept(into().id);
  await until(() => out().state === 'done');
  expect(into()).toMatchObject({ state: 'done', moved: content.length });
  const copy = new Uint8Array(await received[0]!.arrayBuffer());
  expect(Buffer.compare(copy, content)).toBe(0);
});

it('sends nothing when the other person says no', async () => {
  const { technician, customer, a, out, into, received } = setUp();
  technician.offer([new File([bytes(1000)], 'a.pdf')]);
  await until(() => into()?.state === 'asking');
  customer.decline(into().id);
  await until(() => out().state === 'declined');
  expect(a.sent.some((message) => message instanceof ArrayBuffer)).toBe(false);
  expect(received).toEqual([]);
});

it('sends several one after the other, and an empty one too', async () => {
  const { technician, customer, received, out } = setUp(undefined, () => true);
  technician.offer([
    new File([bytes(20_000, 1)], 'uno.txt'),
    new File([], 'vacio.txt'),
    new File([bytes(40_000, 3)], 'tres.txt'),
  ]);
  await until(() => out(2)?.state === 'done');
  expect(customer.getState().transfers.map(({ name, state }) => [name, state])).toEqual([
    ['uno.txt', 'done'],
    ['vacio.txt', 'done'],
    ['tres.txt', 'done'],
  ]);
  expect(received.map((file) => file.size)).toEqual([20_000, 0, 40_000]);
});

it('warns about what could start a program, whatever the name pretends', async () => {
  const { technician, into } = setUp();
  technician.offer([new File(['x'], 'factura.pdf.exe')]);
  await until(() => into()?.state === 'asking');
  expect(into()).toMatchObject({ name: 'factura.pdf.exe', risky: true });
});

/** Writes the first pieces and then waits, so a transfer can be caught halfway. */
function slowSink(pieces: number, onFinish: (file: Blob) => void) {
  const sink = browserSink(onFinish);
  let left = pieces;
  let open = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    open,
    sink: {
      ...sink,
      write: async (piece: Uint8Array) => {
        left -= 1;
        if (left < 0) {
          await gate;
        }
        await sink.write(piece);
      },
    } satisfies FileSink,
  };
}

it('stops when either side cancels, without mixing it into the next file', async () => {
  const got: Blob[] = [];
  const slow = slowSink(100, (file) => got.push(file));
  const { technician, customer, out, into } = setUp(() => slow.sink);
  const first = bytes(4 * 1024 * 1024, 1);
  const second = bytes(300_000, 2);
  technician.offer([new File([first], 'grande.zip'), new File([second], 'bueno.txt')]);
  await until(() => into()?.state === 'asking');
  await customer.accept(into().id);
  await until(() => into().moved > 0);
  customer.cancel(into().id);
  slow.open();
  await until(() => out().state === 'cancelled');
  await until(() => into(1)?.state === 'asking');
  await customer.accept(into(1).id);
  await until(() => out(1).state === 'done');
  expect(got).toHaveLength(1);
  expect(Buffer.compare(new Uint8Array(await got[0]!.arrayBuffer()), second)).toBe(0);
});

it('never holds more than the window in flight', async () => {
  const { technician, customer, a, b, into } = setUp();
  technician.offer([new File([bytes(12 * 1024 * 1024)], 'video.mp4')]);
  await until(() => into()?.state === 'asking');
  b.held = true; // Confirmations do not get back.
  const accepted = customer.accept(into().id);
  await accepted;
  b.release();
  b.held = true;
  for (let i = 0; i < 400; i++) {
    await tick();
  }
  const sent = a.sent.reduce<number>(
    (sum, message) => sum + (message instanceof ArrayBuffer ? message.byteLength : 0),
    0,
  );
  expect(sent).toBeLessThanOrEqual(8 * 1024 * 1024 + 256 * 1024);
  b.release();
  await until(() => into().state === 'done');
});

it('tells the sender when it cannot be written', async () => {
  const cancel = vi.fn(async () => undefined);
  const { technician, customer, out, into } = setUp(() => ({
    write: async () => {
      throw new Error('disk full');
    },
    finish: async () => undefined,
    cancel,
  }));
  technician.offer([new File([bytes(50_000)], 'a.txt')]);
  await until(() => into()?.state === 'asking');
  await customer.accept(into().id);
  await until(() => out().state === 'failed');
  expect(out().failure).toBe('storage');
  expect(into()).toMatchObject({ state: 'failed', failure: 'storage' });
  await until(() => cancel.mock.calls.length === 1);
});

it('marks what a cut left halfway, and sends it again when asked', async () => {
  const got: Blob[] = [];
  const sinks = [
    slowSink(100, (file) => got.push(file)).sink,
    browserSink((file) => got.push(file)),
  ];
  const { technician, customer, a, out, into } = setUp(() => sinks.shift()!);
  const content = bytes(5 * 1024 * 1024);
  technician.offer([new File([content], 'plano.pdf')]);
  await until(() => into()?.state === 'asking');
  await customer.accept(into().id);
  await until(() => into().moved > 0);
  a.close();
  expect(out()).toMatchObject({ state: 'failed', failure: 'lost' });
  expect(into()).toMatchObject({ state: 'failed', failure: 'lost' });

  const [x, y] = channelPair();
  technician.attach({ channel: x, visit: null });
  customer.attach({ channel: y, visit: null });
  technician.retry(out().id);
  await until(() => customer.getState().transfers.at(-1)?.state === 'asking');
  await customer.accept(customer.getState().transfers.at(-1)!.id);
  await until(() => out().state === 'done');
  expect(got).toHaveLength(1);
  expect(Buffer.compare(new Uint8Array(await got[0]!.arrayBuffer()), content)).toBe(0);
});

it('offers a file again only to the person it was meant for', async () => {
  const technician = new FileExchange({ openSink: async () => browserSink(() => undefined) });
  const connect = (visit: string | null) => {
    const [mine] = channelPair();
    technician.attach({ channel: mine, visit });
    return mine;
  };
  const offers = (channel: FakeChannel) =>
    channel.ofType<{ name: string }>('file-offer').map(({ name }) => name);
  const states = () => technician.getState().transfers.map(({ state }) => state);
  // Prepared before anybody comes: it is for the first who does.
  technician.offer([new File(['a'], 'contrato.pdf'), new File(['b'], 'plano.pdf')]);
  const ana = connect('ana');
  expect(offers(ana)).toEqual(['contrato.pdf']);

  // The same person after a cut.
  ana.close();
  const again = connect('ana');
  expect(offers(again)).toEqual(['contrato.pdf']);

  // Somebody else, with one offered and one still waiting.
  again.close();
  technician.offer([new File(['c'], 'claves.txt')]);
  const luis = connect('luis');
  await tick();
  expect(offers(luis)).toEqual([]);
  expect(states()).toEqual(['failed', 'failed', 'failed']);
  technician.retry(technician.getState().transfers[1]!.id);
  expect(offers(luis)).toEqual(['plano.pdf']);

  // An older service does not say who arrived.
  luis.close();
  const nobodyKnows = connect(null);
  await tick();
  expect(offers(nobodyKnows)).toEqual([]);
});

it('refuses more bytes than were announced', async () => {
  const { customer, a, b, received } = setUp();
  const id = crypto.randomUUID();
  a.send(JSON.stringify({ type: 'file-offer', id, name: 'a.txt', size: 10 }));
  await until(() => customer.getState().transfers[0]?.state === 'asking');
  await customer.accept(customer.getState().transfers[0]!.id);
  a.send(JSON.stringify({ type: 'file-start', id }));
  a.send(new ArrayBuffer(16));
  await until(() => customer.getState().transfers[0]?.state === 'failed');
  expect(b.ofType('file-failed')).toEqual([{ type: 'file-failed', id, reason: 'size' }]);
  a.send(JSON.stringify({ type: 'file-end', id }));
  await tick();
  expect(received).toEqual([]);
});

it('ignores bytes nobody accepted and a second offer at the same time', async () => {
  const { customer, a, b, openSink } = setUp();
  a.send(new ArrayBuffer(1024));
  const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
  a.send(JSON.stringify({ type: 'file-offer', id: one, name: 'a', size: 1 }));
  a.send(JSON.stringify({ type: 'file-offer', id: two, name: 'b', size: 1 }));
  await until(() => b.ofType('file-reject').length === 1);
  expect(b.ofType('file-reject')).toEqual([{ type: 'file-reject', id: two }]);
  expect(customer.getState().transfers).toHaveLength(1);
  expect(openSink).not.toHaveBeenCalled();
});

it('never takes an answer to one offer for another, even under the same name', async () => {
  const { customer, a, b, openSink } = setUp();
  const id = crypto.randomUUID();
  a.send(JSON.stringify({ type: 'file-offer', id, name: 'plano.pdf', size: 10 }));
  await until(() => customer.getState().transfers.length === 1);
  const seen = customer.getState().transfers[0]!.id;
  a.send(JSON.stringify({ type: 'file-cancel', id }));
  a.send(JSON.stringify({ type: 'file-offer', id, name: 'virus.exe', size: 10 }));
  await until(() => customer.getState().transfers.length === 2);
  await customer.accept(seen);
  await tick();
  expect(openSink).not.toHaveBeenCalled();
  expect(b.ofType('file-accept')).toEqual([]);
  expect(customer.getState().transfers.map(({ name, state }) => [name, state])).toEqual([
    ['plano.pdf', 'cancelled'],
    ['virus.exe', 'asking'],
  ]);
});

it('does not even offer a file above the limit', () => {
  const { technician, a, out } = setUp();
  const huge = new File(['x'], 'enorme.iso');
  Object.defineProperty(huge, 'size', { value: fileSizeLimit + 1 });
  technician.offer([huge]);
  expect(out()).toMatchObject({ state: 'failed', failure: 'size' });
  // Nor again: it would be just as big.
  technician.retry(out().id);
  expect(technician.getState().transfers).toHaveLength(1);
  expect(a.sent).toEqual([]);
});

it('finishes a file once, whatever the sender repeats', async () => {
  const finish = vi.fn(async () => tick().then(() => undefined));
  const { customer, a, b, into } = setUp(() => ({
    write: async () => undefined,
    finish,
    cancel: async () => undefined,
  }));
  const id = crypto.randomUUID();
  const say = (message: object) => a.send(JSON.stringify({ id, ...message }));
  const finished = vi.fn();
  customer.on('finished', finished);
  say({ type: 'file-offer', name: 'a.txt', size: 4 });
  await until(() => into()?.state === 'asking');
  await customer.accept(into().id);
  say({ type: 'file-start' });
  a.send(new ArrayBuffer(4));
  say({ type: 'file-end' });
  say({ type: 'file-end' });
  say({ type: 'file-end' });
  await until(() => into().state === 'done');
  await tick();
  expect(finish).toHaveBeenCalledTimes(1);
  expect(finished).toHaveBeenCalledTimes(1);
  expect(b.ofType('file-done')).toHaveLength(1);
});

describe('a file that is all there, on its way to its place', () => {
  /** The last step of saving it waits until `place` is called. */
  async function placing() {
    let place = (_works: boolean): void => undefined;
    const cancel = vi.fn(async () => undefined);
    const ends = setUp(() => ({
      write: async () => undefined,
      finish: () =>
        new Promise<void>((resolve, reject) => {
          place = (works) => (works ? resolve() : reject(new Error('disk full')));
        }),
      cancel,
    }));
    const id = crypto.randomUUID();
    const say = (message: object) => ends.a.send(JSON.stringify({ id, ...message }));
    const finished: string[] = [];
    ends.customer.on('finished', ({ state }) => finished.push(state));
    say({ type: 'file-offer', name: 'a.exe', size: 4 });
    await until(() => ends.into()?.state === 'asking');
    await ends.customer.accept(ends.into().id);
    say({ type: 'file-start' });
    ends.a.send(new ArrayBuffer(4));
    say({ type: 'file-end' });
    await tick();
    return { ...ends, say, finished, cancel, place: (works = true) => place(works) };
  }

  // Each of these would leave it in the folder without a trace in the record.
  it.each(['file-cancel', 'file-failed', 'more bytes', 'the connection', 'the button'])(
    'is recorded as received, whatever happens meanwhile: %s',
    async (what) => {
      const { customer, a, into, say, place, finished, cancel } = await placing();
      if (what === 'more bytes') {
        say({ type: 'file-start' });
        a.send(new ArrayBuffer(1));
      } else if (what === 'the connection') {
        a.close();
      } else if (what === 'the button') {
        customer.cancel(into().id);
      } else {
        say({ type: what, reason: 'read' });
      }
      await tick();
      place();
      await until(() => into().state !== 'moving');
      expect(into().state).toBe('done');
      expect(finished).toEqual(['done']);
      expect(cancel).not.toHaveBeenCalled();
    },
  );

  it('is not, when the disk refuses it at the end', async () => {
    const { a, b, into, place, finished } = await placing();
    place(false);
    await until(() => into().state === 'failed');
    expect(into().failure).toBe('storage');
    expect(finished).toEqual(['failed']);
    expect(b.ofType('file-failed')).toHaveLength(1);
    expect(b.ofType('file-done')).toEqual([]);
    // And the next one finds the way free.
    a.send(JSON.stringify({ type: 'file-offer', id: crypto.randomUUID(), name: 'b', size: 1 }));
    await until(() => into(1)?.state === 'asking');
  });

  it('lets the next one in after a new connection', async () => {
    const { customer, a, into, place } = await placing();
    a.close();
    place();
    await until(() => into().state === 'done');
    const [mine, theirs] = channelPair();
    customer.attach({ channel: theirs, visit: 'again' });
    const id = crypto.randomUUID();
    mine.send(JSON.stringify({ type: 'file-offer', id, name: 'b.txt', size: 0 }));
    await until(() => into(1)?.state === 'asking');
    void customer.accept(into(1).id);
    await until(() => theirs.ofType('file-accept').length === 1);
  });
});

it('stops asking after several offers withdrawn before an answer', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const { customer, a, b, openSink } = setUp();
  const offered = vi.fn();
  customer.on('offered', offered);
  const offer = () => {
    const id = crypto.randomUUID();
    a.send(JSON.stringify({ type: 'file-offer', id, name: 'a.txt', size: 1 }));
    return id;
  };
  for (let i = 0; i < 2_000; i++) {
    a.send(JSON.stringify({ type: 'file-cancel', id: offer() }));
  }
  await tick();
  expect(offered.mock.calls.length).toBeLessThanOrEqual(5);
  expect(customer.getState().transfers.length).toBeLessThanOrEqual(5);
  expect(b.ofType('file-reject').length).toBeGreaterThan(1_900);

  clock.mockReturnValue(200_000);
  offer();
  await tick();
  expect(customer.getState().transfers.at(-1)?.state).toBe('asking');
  expect(openSink).not.toHaveBeenCalled();
  clock.mockRestore();
});

it('keeps a list that a person can read, and never drops what has arrived', async () => {
  const { technician, customer, a } = setUp(undefined, () => true);
  technician.offer(Array.from({ length: 30 }, (_, i) => new File(['x'], `foto ${i}.jpg`)));
  await until(() => technician.getState().transfers.every(({ state }) => state === 'done'));
  for (let i = 0; i < 3_000; i++) {
    const id = crypto.randomUUID();
    a.send(JSON.stringify({ type: 'file-offer', id, name: 'a.txt', size: 1 }));
    a.send(JSON.stringify({ type: 'file-cancel', id }));
  }
  await tick();
  const { transfers } = customer.getState();
  expect(transfers.length).toBeLessThanOrEqual(500);
  expect(transfers.filter(({ state }) => state === 'done')).toHaveLength(30);
});
