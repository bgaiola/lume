import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ChatLog, type ChatMemory } from '../src/chat-log';

import { channelPair, settle } from './fakes';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function connect(a: ChatLog, b: ChatLog, visits: [string, string] = ['tech', 'ana']) {
  const [x, y] = channelPair();
  a.attach({ channel: x, visit: visits[1] });
  b.attach({ channel: y, visit: visits[0] });
  await settle();
  return [x, y] as const;
}
const texts = (log: ChatLog) => log.getState().entries.map(({ text }) => text);

it('delivers both ways and says when a message has arrived', async () => {
  const technician = new ChatLog();
  const customer = new ChatLog();
  await connect(technician, customer);
  expect(technician.getState().status).toBe('ready');
  technician.send('  Hola, Ana  ');
  customer.send('Buenos días');
  await settle();
  expect(texts(technician)).toEqual(['Hola, Ana', 'Buenos días']);
  expect(texts(customer)).toEqual(['Buenos días', 'Hola, Ana']);
  expect(technician.getState().entries[0]).toMatchObject({ mine: true, status: 'delivered' });
});

it('delivers after a cut what was written during it, once', async () => {
  const technician = new ChatLog();
  const customer = new ChatLog();
  const [channel] = await connect(technician, customer);
  channel.close();
  expect(technician.getState().status).toBe('waiting');
  technician.send('¿Sigues ahí?');
  expect(technician.getState().entries.at(-1)?.status).toBe('sending');
  await connect(technician, customer);
  await connect(technician, customer);
  expect(texts(customer)).toEqual(['¿Sigues ahí?']);
  expect(technician.getState().entries.at(-1)?.status).toBe('delivered');
});

it('does not repeat a message whose confirmation was lost', async () => {
  const technician = new ChatLog();
  const customer = new ChatLog();
  const heard = vi.fn();
  customer.on('message', heard);
  const [, back] = await connect(technician, customer);
  back.held = true; // The confirmation never leaves.
  technician.send('Una sola vez');
  await settle();
  back.close();
  expect(technician.getState().entries[0]?.status).toBe('sending');
  await connect(technician, customer);
  expect(texts(customer)).toEqual(['Una sola vez']);
  expect(heard).toHaveBeenCalledTimes(1);
  expect(technician.getState().entries[0]?.status).toBe('delivered');
});

it('never hands somebody else what was written for the person before', async () => {
  const technician = new ChatLog();
  const [channel] = await connect(technician, new ChatLog());
  channel.close();
  technician.send('La clave que me pediste');
  const stranger = new ChatLog();
  await connect(technician, stranger, ['tech', 'another-person']);
  expect(texts(stranger)).toEqual([]);
  expect(technician.getState().entries.at(-1)?.status).toBe('lost');
});

it('remembers who each message was for, also after reloading and with an older service', async () => {
  let saved: string | null = null;
  const memory: ChatMemory = {
    load: () => saved,
    save: (text) => {
      saved = text;
    },
  };
  const technician = new ChatLog(memory);
  const [channel] = await connect(technician, new ChatLog());
  channel.close();
  technician.send('Solo para Ana');

  const reloaded = new ChatLog(memory);
  const stranger = new ChatLog();
  await connect(reloaded, stranger, ['tech', 'another-person']);
  expect(texts(stranger)).toEqual([]);
  expect(reloaded.getState().entries.at(-1)?.status).toBe('lost');

  const [again] = await connect(reloaded, stranger, ['tech', 'another-person']);
  again.close();
  reloaded.send('Tampoco para un desconocido');
  const [a, b] = channelPair();
  const unnamed = new ChatLog();
  reloaded.attach({ channel: a, visit: null });
  unnamed.attach({ channel: b, visit: null });
  await settle();
  expect(texts(unnamed)).toEqual([]);
});

it('remembers it as well for what is written after reloading, before anybody is back', async () => {
  let saved: string | null = null;
  const memory: ChatMemory = {
    load: () => saved,
    save: (text) => {
      saved = text;
    },
  };
  const [channel] = await connect(new ChatLog(memory), new ChatLog());
  channel.close();
  const reloaded = new ChatLog(memory);
  reloaded.send('Ana, sigo contigo');
  const stranger = new ChatLog();
  await connect(reloaded, stranger, ['tech', 'another-person']);
  expect(texts(stranger)).toEqual([]);
});

it('gives whoever arrives first what was written before anybody came, and nobody else', async () => {
  const customer = new ChatLog();
  customer.send('Hola, ya estoy aquí');
  // They arrive, and are gone before receiving it.
  const [a, b] = channelPair();
  b.held = true;
  a.held = true;
  customer.attach({ channel: a, visit: 'first' });
  a.close();
  const second = new ChatLog();
  await connect(second, customer, ['second', 'ana']);
  expect(texts(second)).toEqual([]);

  const early = new ChatLog();
  early.send('Buenos días');
  const technician = new ChatLog();
  await connect(technician, early);
  expect(texts(technician)).toEqual(['Buenos días']);
});

it('survives reloading the page, and ignores a damaged copy', async () => {
  let saved: string | null = null;
  const memory: ChatMemory = {
    load: () => saved,
    save: (text) => {
      saved = text;
    },
  };
  const technician = new ChatLog();
  const customer = new ChatLog(memory);
  await connect(technician, customer);
  technician.send('Primero');
  await settle();
  const reloaded = new ChatLog(memory);
  expect(texts(reloaded)).toEqual(['Primero']);
  await connect(technician, reloaded);
  technician.send('Segundo');
  await settle();
  expect(texts(reloaded)).toEqual(['Primero', 'Segundo']);

  saved = '{"visit":7,"entries":[{"id":1},"x",null]}';
  expect(new ChatLog(memory).getState().entries).toEqual([]);
  saved = '{broken';
  expect(new ChatLog(memory).getState().entries).toEqual([]);
});

it('says so when the other end never answers', async () => {
  const technician = new ChatLog();
  const [channel] = channelPair();
  technician.attach({ channel, visit: null });
  vi.advanceTimersByTime(6_100);
  expect(technician.getState().status).toBe('silent');
});

it('shows that the other person is writing, and stops showing it', async () => {
  const technician = new ChatLog();
  const customer = new ChatLog();
  const [, back] = await connect(technician, customer);
  customer.typing();
  customer.typing();
  await settle();
  expect(back.ofType('chat-typing')).toHaveLength(1);
  expect(technician.getState().typing).toBe(true);
  vi.advanceTimersByTime(4_100);
  expect(technician.getState().typing).toBe(false);
});

it('refuses empty and endless messages', () => {
  const log = new ChatLog();
  expect(log.send('   ')).toBe(false);
  expect(log.send('x'.repeat(1001))).toBe(false);
  expect(log.getState().entries).toEqual([]);
});

it('takes only so much from somebody who writes without end', async () => {
  const customer = new ChatLog();
  const [x, y] = channelPair();
  customer.attach({ channel: y, visit: 'tech' });
  await settle();
  const changes = vi.fn();
  customer.subscribe(changes);
  const write = async (times: number) => {
    for (let i = 0; i < times; i++) {
      const message = { type: 'chat-message', id: crypto.randomUUID(), text: `ruido ${i}` };
      x.send(JSON.stringify(message));
      x.send(JSON.stringify({ type: 'chat-typing' }));
      if (i % 50 === 0) {
        await settle();
      }
    }
    await settle();
  };
  await write(2_000);
  expect(changes.mock.calls.length).toBeLessThan(500);
  // Nothing was lost in silence: whoever wrote them sees which ones have arrived.
  expect(y.ofType('chat-received')).toHaveLength(customer.getState().entries.length);
  vi.advanceTimersByTime(60_000);
  await write(1);
  expect(texts(customer).at(-1)).toBe('ruido 0');
});
