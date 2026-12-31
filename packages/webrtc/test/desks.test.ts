import { clipboardTextLimit, type AssistanceKind, type ManualInput } from '@lume/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomerDesk, type CustomerShare, type CustomerTools } from '../src/customer-desk';
import { TechnicianDesk } from '../src/technician-desk';

import { channelPair, settle, type FakeChannel } from './fakes';

const everything = [
  'input',
  'displays',
  'clipboard',
  'files',
  'reshare',
  'pointer',
  'voice',
] as const;
const click: ManualInput = { kind: 'click', x: 0.5, y: 0.5, button: 'left' };
const move = (x: number): ManualInput => ({ kind: 'move', x, y: 0.5 });

function fakeTools() {
  const done: { id: string; input: ManualInput }[] = [];
  const tools = {
    allowControl: vi.fn(async () => undefined),
    revokeControl: vi.fn(async () => undefined),
    input: vi.fn(async (id: string, input: ManualInput) => {
      done.push({ id, input });
    }),
    switchDisplay: vi.fn(async () => undefined),
    allowClipboard: vi.fn(async () => undefined),
    revokeClipboard: vi.fn(async () => undefined),
    readClipboard: vi.fn(async () => 'texto copiado'),
    writeClipboard: vi.fn(async () => undefined),
  } satisfies CustomerTools;
  return { tools, done };
}
const twoMonitors = (tools: CustomerTools): CustomerShare => ({
  source: 'display',
  tools,
  display: 1,
  displays: [
    { id: 1, title: 'Monitor 1' },
    { id: 2, title: 'Monitor 2' },
  ],
});

function setUp(
  share: CustomerShare | null,
  features: readonly (typeof everything)[number][] = everything,
) {
  const technician = new TechnicianDesk([...everything]);
  const customer = new CustomerDesk({ platform: 'windows', version: '0.4.0', features });
  const [a, b] = channelPair();
  customer.setShare(share);
  technician.attach({ channel: a, visit: null });
  customer.attach({ channel: b, visit: null });
  technician.setConnected(true);
  return { technician, customer, a: a as FakeChannel, b: b as FakeChannel };
}
async function grant(
  desks: ReturnType<typeof setUp>,
  kind: Exclude<AssistanceKind, 'display'>,
): Promise<void> {
  desks.technician.ask(kind);
  await settle();
  expect(desks.customer.getState().question?.kind).toBe(kind);
  await desks.customer.allow(desks.customer.getState().question!.id);
  await settle();
  expect(desks.technician.getState().permissions[kind]).toBe('granted');
}

/** As the interface does it: the answer names the question on screen. */
const allow = (desk: CustomerDesk) => desk.allow(desk.getState().question?.id ?? 'none');
const deny = (desk: CustomerDesk) => desk.deny(desk.getState().question?.id ?? 'none');

const noon = Date.UTC(2027, 0, 1, 12);
let now = noon;
beforeEach(() => {
  now = noon;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('asking and answering', () => {
  it('introduces what the customer shows and what their computer can do', async () => {
    const { tools } = fakeTools();
    const { technician } = setUp(twoMonitors(tools));
    await settle();
    expect(technician.getState()).toMatchObject({
      customer: { control: true, platform: 'windows', version: '0.4.0' },
      share: { active: true, source: 'display', display: 1 },
    });
  });

  it('does nothing until the customer says yes, and stops when they change their mind', async () => {
    const { tools, done } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    const { technician, customer } = desks;
    expect(technician.act(click)).toBe(false);
    technician.ask('control');
    await settle();
    expect(technician.getState().permissions.control).toBe('asked');
    expect(technician.act(click)).toBe(false);
    expect(tools.allowControl).not.toHaveBeenCalled();
    await allow(customer);
    await settle();
    expect(technician.act(click)).toBe(true);
    await settle();
    expect(done).toHaveLength(1);

    const ended = vi.fn();
    technician.on('ended', ended);
    customer.stop('control');
    await settle();
    expect(tools.revokeControl).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledWith({ kind: 'control', by: 'customer' });
    expect(technician.act(click)).toBe(false);
  });

  it('takes no for an answer', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    const denied = vi.fn();
    technician.on('denied', denied);
    await settle();
    technician.ask('record');
    await settle();
    deny(customer);
    await settle();
    expect(denied).toHaveBeenCalledWith({ kind: 'record' });
    expect(technician.getState().permissions.record).toBe('none');
  });

  it('refuses without asking what this computer cannot do', async () => {
    const { technician, customer, b } = setUp({ source: 'browser', tools: null });
    await settle();
    for (const kind of ['control', 'clipboard'] as const) {
      technician.ask(kind);
    }
    await settle();
    expect(customer.getState().question).toBeNull();
    expect(b.ofType('decision')).toHaveLength(2);
    expect(b.ofType<{ allow: boolean }>('decision').every(({ allow }) => !allow)).toBe(true);
    technician.ask('capture');
    await settle();
    expect(customer.getState().question?.kind).toBe('capture');
  });

  it('refuses everything while nothing is being shown', async () => {
    const { technician, customer } = setUp(null);
    await settle();
    technician.ask('record');
    await settle();
    expect(customer.getState().question).toBeNull();
    expect(technician.getState().permissions.record).toBe('none');
  });

  it('asks one thing at a time', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.ask('control');
    technician.ask('record');
    await settle();
    expect(customer.getState().question?.kind).toBe('control');
    deny(customer);
    expect(customer.getState().question?.kind).toBe('record');
    await allow(customer);
    expect(customer.getState().active).toEqual(['record']);
  });

  it('never takes an answer to one question for another', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.ask('capture');
    await settle();
    const seen = customer.getState().question!.id;
    // The question changes while the customer's finger is on its way to the button.
    technician.stop('capture');
    technician.ask('control');
    await settle();
    expect(customer.getState().question?.kind).toBe('control');
    await customer.allow(seen);
    await settle();
    expect(tools.allowControl).not.toHaveBeenCalled();
    expect(technician.getState().permissions.control).toBe('asked');
  });

  it('answers a repeated question name with a refusal', async () => {
    const { tools } = fakeTools();
    const { technician, customer, a, b } = setUp(twoMonitors(tools));
    await settle();
    technician.ask('capture');
    await settle();
    const { id } = customer.getState().question!;
    technician.stop('capture');
    a.send(JSON.stringify({ type: 'request', kind: 'control', id }));
    await settle();
    expect(customer.getState().question).toBeNull();
    expect(b.ofType('decision').at(-1)).toMatchObject({ kind: 'control', id, allow: false });
  });

  it('withdraws the question when the technician changes their mind', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.ask('control');
    await settle();
    technician.stop('control');
    await settle();
    expect(customer.getState().question).toBeNull();
  });

  it('takes control back if the technician withdrew while the system was answering', async () => {
    const { tools } = fakeTools();
    let finish = (): void => undefined;
    tools.allowControl.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.ask('control');
    await settle();
    const allowing = allow(customer);
    technician.stop('control');
    await settle();
    finish();
    await allowing;
    expect(tools.revokeControl).toHaveBeenCalled();
    expect(customer.getState().active).toEqual([]);
  });

  it('says no when the system does not let it, and tells the customer', async () => {
    const { tools } = fakeTools();
    tools.allowControl.mockRejectedValue(new Error('ACCESSIBILITY'));
    const { technician, customer } = setUp(twoMonitors(tools));
    const trouble = vi.fn();
    customer.on('trouble', trouble);
    await settle();
    technician.ask('control');
    await settle();
    await allow(customer);
    await settle();
    expect(trouble).toHaveBeenCalledWith({ kind: 'control', error: expect.any(Error) as Error });
    expect(technician.getState().permissions.control).toBe('none');
  });
});

describe('what ends every permission', () => {
  const kinds = ['control', 'record', 'capture', 'clipboard'] as const;
  async function allGranted() {
    const { tools } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    for (const kind of kinds) {
      await grant(desks, kind);
    }
    expect(desks.customer.getState().active).toEqual([...kinds]);
    return { ...desks, tools };
  }

  it.each([
    [
      'stopping the share',
      (d: Awaited<ReturnType<typeof allGranted>>) => d.customer.setShare(null),
    ],
    [
      'showing something else',
      (d: Awaited<ReturnType<typeof allGranted>>) =>
        d.customer.setShare({ source: 'window', tools: d.tools }),
    ],
    ['losing the connection', (d: Awaited<ReturnType<typeof allGranted>>) => d.a.close()],
  ])('%s', async (_name, end) => {
    const desks = await allGranted();
    end(desks);
    await settle();
    expect(desks.customer.getState().active).toEqual([]);
    expect(Object.values(desks.technician.getState().permissions)).toEqual(Array(5).fill('none'));
    expect(desks.tools.revokeControl).toHaveBeenCalled();
    expect(desks.tools.revokeClipboard).toHaveBeenCalled();
  });
});

describe('actions', () => {
  it('drops those made blindly during a cut, but lets go of the button', async () => {
    const { tools, done } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    const { technician, a } = desks;
    technician.act(click);
    await settle();
    expect(done).toHaveLength(1);

    a.held = true; // The network goes. Nobody knows yet.
    now += 100;
    technician.act(click);
    technician.act({ kind: 'up', x: 0.5, y: 0.5, button: 'left' });
    now += 9_000;
    a.release();
    await settle();
    expect(done.slice(1).map(({ input }) => input.kind)).toEqual(['up']);

    technician.act(click);
    await settle();
    expect(done.at(-1)?.input.kind).toBe('click');
  });

  it('are carried out again after the clock of the other computer changes', async () => {
    const { tools, done } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    const id = desks.a.ofType<{ id: string }>('request').at(-1)!.id;
    let theirs = now;
    const click = async () => {
      const input = { kind: 'click', x: 0.5, y: 0.5, button: 'left' };
      desks.a.send(JSON.stringify({ type: 'input', id, input, at: theirs }));
      await settle();
    };
    const wait = (ms: number) => {
      now += ms;
      theirs += ms;
    };
    await click();
    expect(done).toHaveLength(1);

    // It was ten minutes ahead, and somebody has put it right.
    theirs -= 10 * 60_000;
    for (let i = 0; i < 5; i++) {
      wait(500);
      await click();
    }
    expect(done, 'they may still be from before a cut').toHaveLength(1);
    wait(1_000);
    await click();
    wait(100);
    await click();
    expect(done.length).toBeGreaterThanOrEqual(2);

    // And a cut after that is told apart as always.
    const { length } = done;
    now += 9_000;
    await click();
    expect(done).toHaveLength(length);
    theirs += 9_000;
    await click();
    expect(done).toHaveLength(length + 1);
  });

  it('are not sent while the connection is known to be down', async () => {
    const { tools } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    desks.technician.setConnected(false);
    expect(desks.technician.act(click)).toBe(false);
    expect(desks.technician.act({ kind: 'up', x: 0, y: 0, button: 'left' })).toBe(true);
  });

  it('are not sent over a picture that is not there', async () => {
    const { tools } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    desks.customer.setFrame('secure');
    await settle();
    expect(desks.technician.act(click)).toBe(false);
    desks.customer.setFrame('visible');
    await settle();
    expect(desks.technician.act(click)).toBe(true);
  });

  it('keep only the last position, in order with everything else', async () => {
    const { tools, done } = fakeTools();
    let release = (): void => undefined;
    tools.input.mockImplementationOnce(
      (id: string, input: ManualInput) =>
        new Promise((resolve) => {
          release = () => {
            done.push({ id, input });
            resolve(undefined);
          };
        }),
    );
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    for (const input of [move(0.1), move(0.2), move(0.3), click, move(0.4), move(0.5)]) {
      desks.technician.act(input);
    }
    await settle();
    release();
    await settle();
    expect(done.map(({ input }) => ('x' in input ? input.x : null))).toEqual([0.1, 0.3, 0.5, 0.5]);
    expect(done.map(({ input }) => input.kind)).toEqual(['move', 'move', 'click', 'move']);
  });

  it('stop control when the computer cannot keep up', async () => {
    const { tools } = fakeTools();
    tools.input.mockImplementation(() => new Promise(() => undefined));
    const desks = setUp(twoMonitors(tools));
    const trouble = vi.fn();
    desks.customer.on('trouble', trouble);
    await settle();
    await grant(desks, 'control');
    for (let i = 0; i < 80; i++) {
      desks.technician.act(click);
    }
    await settle(200);
    expect(trouble).toHaveBeenCalledTimes(1);
    expect(desks.customer.getState().active).toEqual([]);
  });

  it('wait while the person is being asked something, so that nobody else can answer', async () => {
    const { tools, done } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    const { technician, customer } = desks;
    await settle();
    await grant(desks, 'control');
    technician.act({ kind: 'down', x: 0.5, y: 0.5, button: 'left' });
    await settle();

    // One is still being carried out and there are more behind it when the question arrives.
    let finish = (): void => undefined;
    tools.input.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
    );
    technician.act(move(0.1));
    technician.act({ kind: 'press', key: 'Tab', modifiers: ['alt'] });
    technician.act({ kind: 'press', key: 'Enter', modifiers: [] });
    technician.ask('record');
    technician.act({ kind: 'press', key: 'Enter', modifiers: [] });
    technician.act({ kind: 'up', x: 0.5, y: 0.5, button: 'left' });
    await settle();
    expect(customer.getState().question?.kind).toBe('record');
    finish();
    await settle();
    expect(done.map(({ input }) => input.kind)).toEqual(['down', 'up']);

    await deny(customer);
    await settle();
    technician.act(click);
    await settle();
    expect(done.at(-1)?.input).toEqual(click);
  });

  it('with somebody else’s permission are ignored', async () => {
    const { tools, done } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    desks.a.send(JSON.stringify({ type: 'input', id: crypto.randomUUID(), input: click }));
    await settle();
    expect(done).toEqual([]);
  });
});

describe('monitors', () => {
  it('asks before showing another one, and not to go back to one already shown', async () => {
    const { tools } = fakeTools();
    const { technician, customer, b } = setUp(twoMonitors(tools));
    await settle();
    technician.askForDisplay(2);
    await settle();
    expect(customer.getState().question).toMatchObject({ display: { title: 'Monitor 2' } });
    expect(tools.switchDisplay).not.toHaveBeenCalled();
    await allow(customer);
    await settle();
    expect(tools.switchDisplay).toHaveBeenLastCalledWith(2);
    expect(technician.getState().share?.display).toBe(2);

    technician.askForDisplay(1);
    await settle();
    expect(customer.getState().question).toBeNull();
    expect(tools.switchDisplay).toHaveBeenLastCalledWith(1);
    technician.askForDisplay(2);
    await settle();
    expect(tools.switchDisplay).toHaveBeenLastCalledWith(2);
    expect(b.ofType<{ allow: boolean }>('decision').map(({ allow }) => allow)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('asks again after sharing starts anew', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.askForDisplay(2);
    await settle();
    await allow(customer);
    customer.setShare(twoMonitors(tools));
    await settle();
    technician.askForDisplay(2);
    await settle();
    expect(customer.getState().question?.kind).toBe('display');
  });

  it('asks again when the technician comes with a new connection', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.askForDisplay(2);
    await settle();
    await allow(customer);
    await settle();

    const [a, b] = channelPair();
    technician.attach({ channel: a, visit: null });
    customer.attach({ channel: b, visit: null });
    await settle();
    // What is on screen goes on being shown.
    technician.askForDisplay(2);
    await settle();
    expect(customer.getState().question).toBeNull();
    tools.switchDisplay.mockClear();
    technician.askForDisplay(1);
    await settle();
    expect(customer.getState().question).toMatchObject({ display: { title: 'Monitor 1' } });
    expect(tools.switchDisplay).not.toHaveBeenCalled();
  });

  it('refuses one that does not exist', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    technician.askForDisplay(7);
    await settle();
    expect(customer.getState().question).toBeNull();
    expect(technician.getState().permissions.display).toBe('none');
  });
});

describe('clipboard', () => {
  const copy: ManualInput = { kind: 'press', key: 'c', modifiers: ['control'] };
  const paste: ManualInput = { kind: 'press', key: 'v', modifiers: ['control'] };

  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  /** A computer with a clipboard, and programs that take their time. */
  async function sharing({ copyMs = 0, copies = 'lo copiado' as string | null } = {}) {
    const { tools } = fakeTools();
    const there = { text: 'de antes', order: [] as string[], tools };
    tools.readClipboard.mockImplementation(async () => {
      there.order.push('read');
      return there.text;
    });
    tools.writeClipboard.mockImplementation((async (_id: string, text: string) => {
      there.order.push('write');
      there.text = text;
    }) as never);
    tools.input.mockImplementation(async (_id, input) => {
      there.order.push(input.kind === 'press' ? input.key : input.kind);
      if (input.kind === 'press' && input.key === 'c' && copies !== null) {
        setTimeout(() => (there.text = copies), copyMs);
      }
    });
    const desks = setUp(twoMonitors(tools));
    const heard: unknown[] = [];
    desks.technician.on('clipboard', (event) => heard.push(event));
    desks.technician.on('clipboardFailed', (event) => heard.push(event));
    await settle();
    await grant(desks, 'control');
    const pass = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await settle();
    };
    return { ...desks, there, heard, pass };
  }

  it('is not touched without permission, and the keys still work', async () => {
    const { technician, there, heard, pass } = await sharing();
    technician.act(copy, null);
    technician.act(paste, 'hola');
    technician.readClipboard();
    await pass(3_000);
    expect(there.order).toEqual(['c', 'v']);
    expect(there.text).toBe('lo copiado');
    expect(heard).toEqual([]);
  });

  it('brings what was copied, however long the program takes', async () => {
    const desks = await sharing({ copyMs: 900 });
    await grant(desks, 'clipboard');
    desks.technician.act(copy, null);
    await desks.pass(800);
    expect(desks.heard, 'what is there is from before').toEqual([]);
    await desks.pass(300);
    expect(desks.heard).toEqual([{ text: 'lo copiado' }]);
    await desks.pass(5_000);
    expect(desks.heard).toHaveLength(1);
  });

  it('says that nothing was copied instead of bringing what was there before', async () => {
    const desks = await sharing({ copies: null });
    await grant(desks, 'clipboard');
    desks.technician.act(copy, null);
    await desks.pass(5_000);
    expect(desks.heard).toEqual([{ reason: 'unchanged' }]);
    desks.technician.readClipboard();
    await desks.pass(0);
    expect(desks.heard.at(-1)).toEqual({ text: 'de antes' });
  });

  it('pastes only what the technician sent', async () => {
    const desks = await sharing();
    await grant(desks, 'clipboard');
    desks.there.order.length = 0;
    desks.technician.act(paste, 'hola');
    await desks.pass(0);
    expect(desks.there.order).toEqual(['write', 'v']);

    desks.there.tools.writeClipboard.mockRejectedValueOnce('Clipboard unavailable');
    desks.technician.act(paste, 'adiós');
    await desks.pass(0);
    expect(desks.there.order, 'the old text would have been pasted').toEqual(['write', 'v']);
    expect(desks.heard).toEqual([{ reason: 'unpasted' }]);

    // The customer changes their mind while it is on its way.
    desks.technician.act(paste, 'tarde');
    desks.customer.stop('clipboard');
    await desks.pass(0);
    expect(desks.there.order).toEqual(['write', 'v']);
  });

  it.each([
    ['copies', copy, null, 'readClipboard'],
    ['pastes', paste, 'hola', 'writeClipboard'],
  ] as const)(
    'does not press what %s when a question comes up meanwhile',
    async (_what, input, text, tool) => {
      const desks = await sharing();
      await grant(desks, 'clipboard');
      desks.there.order.length = 0;
      let go = (_text: string): void => undefined;
      desks.there.tools[tool].mockImplementationOnce(
        (() => new Promise<string>((resolve) => (go = resolve))) as never,
      );
      desks.technician.act(input, text);
      await settle();
      desks.technician.ask('record');
      await settle();
      expect(desks.customer.getState().question?.kind).toBe('record');
      go('de antes');
      await desks.pass(5_000);
      expect(desks.there.order).toEqual([]);

      // Nor when control ended in between.
      deny(desks.customer);
      desks.there.tools[tool].mockImplementationOnce(
        (() => new Promise<string>((resolve) => (go = resolve))) as never,
      );
      desks.technician.act(input, text);
      await settle();
      desks.customer.stop('control');
      go('de antes');
      await desks.pass(5_000);
      expect(desks.there.order).toEqual([]);
    },
  );

  it('does not take the text of the technician for one copied there', async () => {
    const desks = await sharing({ copies: null });
    await grant(desks, 'clipboard');
    desks.technician.act(copy, null);
    await desks.pass(200);
    desks.technician.act(paste, 'mío');
    await desks.pass(5_000);
    expect(desks.heard).toEqual([]);
  });

  it.each([
    ['No text in clipboard', 'empty'],
    ['Text too long', 'long'],
    ['Clipboard unavailable', 'unavailable'],
  ])('says why there is nothing to bring: %s', async (message, reason) => {
    const desks = await sharing();
    await grant(desks, 'clipboard');
    desks.there.tools.readClipboard.mockRejectedValue(message);
    desks.technician.readClipboard();
    await desks.pass(0);
    expect(desks.heard).toEqual([{ reason }]);
  });

  it('says that what was copied is too long, whatever was there before', async () => {
    const desks = await sharing({ copies: null });
    await grant(desks, 'clipboard');
    desks.technician.act(copy, null);
    await desks.pass(20);
    desks.there.tools.readClipboard.mockRejectedValue('Text too long');
    await desks.pass(5_000);
    desks.technician.act(copy, null);
    await desks.pass(5_000);
    expect(desks.heard).toEqual([{ reason: 'long' }, { reason: 'long' }]);
  });

  it('does not even try to send one that is too long', async () => {
    const desks = await sharing();
    await grant(desks, 'clipboard');
    desks.there.order.length = 0;
    expect(desks.technician.act(paste, 'x'.repeat(clipboardTextLimit + 1))).toBe(false);
    expect(desks.technician.act(paste, '\u0001'.repeat(clipboardTextLimit))).toBe(false);
    expect(desks.technician.act(paste, 'ñ'.repeat(clipboardTextLimit))).toBe(true);
    await desks.pass(0);
    expect(desks.there.order).toEqual(['write', 'v']);
  });
});

describe('somebody who sends without end', () => {
  it('cannot keep the customer from using the page', async () => {
    const { tools } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    const changes = vi.fn();
    desks.customer.subscribe(changes);
    for (let i = 0; i < 5_000 && desks.a.readyState === 'open'; i++) {
      desks.a.send(JSON.stringify({ type: 'voice', on: i % 2 === 0 }));
      if (i % 100 === 0) {
        await settle(200);
      }
    }
    expect(desks.b.readyState).toBe('closed');
    expect(changes.mock.calls.length).toBeLessThan(500);
    expect(desks.customer.getState()).toMatchObject({ active: [], question: null });
  });

  it('cannot do it with questions that are withdrawn at once either', async () => {
    const { tools } = fakeTools();
    const { technician, customer } = setUp(twoMonitors(tools));
    await settle();
    let questions = 0;
    customer.subscribe(() => {
      questions += customer.getState().question ? 1 : 0;
    });
    const insist = async (times: number) => {
      for (let i = 0; i < times; i++) {
        technician.ask('record');
        await settle();
        technician.stop('record');
        await settle();
      }
    };
    await insist(40);
    expect(questions).toBeLessThanOrEqual(10);
    // A while later they can ask again.
    now += 60_000;
    technician.ask('record');
    await settle();
    expect(customer.getState().question?.kind).toBe('record');
  });

  it('is not somebody who moves the mouse and works at full speed', async () => {
    const { tools, done } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    await settle();
    await grant(desks, 'control');
    for (let i = 0; i < 20_000; i++) {
      desks.technician.act(i % 10 === 0 ? click : move((i % 100) / 100));
      now += 4;
      if (i % 20 === 0) {
        await settle(60);
      }
    }
    await settle(100);
    expect(desks.customer.getState().active).toEqual(['control']);
    expect(done.length).toBeGreaterThan(2_000);
  });
});

it.each([
  ['Elevated window', 'elevated'],
  ['Application not allowed', 'application'],
])('goes on after a refusal of one action (%s), and says it once', async (message, reason) => {
  const { tools } = fakeTools();
  const desks = setUp(twoMonitors(tools));
  await settle();
  await grant(desks, 'control');
  const refused = vi.fn();
  const trouble = vi.fn();
  desks.technician.on('refused', refused);
  desks.customer.on('trouble', trouble);
  // Tauri rejects with a plain text.
  tools.input.mockRejectedValueOnce(message).mockRejectedValueOnce(message);
  for (let i = 0; i < 3; i++) {
    desks.technician.act(click);
    await settle();
  }
  expect(refused.mock.calls).toEqual([[{ reason }]]);
  expect(trouble).toHaveBeenCalledTimes(1);
  expect(desks.technician.getState().permissions.control).toBe('granted');
  tools.input.mockRejectedValueOnce(message);
  desks.technician.act(click);
  await settle();
  expect(refused).toHaveBeenCalledTimes(2);
});

it('tells only the technician that the window of Lume is in front, and goes on', async () => {
  const { tools } = fakeTools();
  const desks = setUp(twoMonitors(tools));
  await settle();
  await grant(desks, 'control');
  const refused = vi.fn();
  const trouble = vi.fn();
  desks.technician.on('refused', refused);
  desks.customer.on('trouble', trouble);
  const type = async (text: string) => {
    desks.technician.act({ kind: 'text', text });
    await settle();
  };
  tools.input.mockRejectedValueOnce('Lume in front').mockRejectedValueOnce('Lume in front');
  await type('h');
  await type('o');
  expect(refused.mock.calls).toEqual([[{ reason: 'lume' }]]);
  await type('l');
  tools.input.mockRejectedValueOnce('Lume in front');
  await type('a');
  expect(refused).toHaveBeenCalledTimes(2);
  // The notice has gone by then, and they are still writing.
  now += 5_000;
  tools.input.mockRejectedValueOnce('Lume in front');
  await type('s');
  expect(refused).toHaveBeenCalledTimes(3);
  // The customer is reading the chat, and there is nothing wrong with that.
  expect(trouble).not.toHaveBeenCalled();
  expect(desks.technician.getState().permissions.control).toBe('granted');
});

describe('with an application from before', () => {
  it('0.3 on the customer’s side: only sends what it understands', async () => {
    const technician = new TechnicianDesk([...everything]);
    const [a, b] = channelPair();
    technician.attach({ channel: a, visit: null });
    technician.setConnected(true);
    b.send(JSON.stringify({ type: 'ready', control: true }));
    b.send(JSON.stringify({ type: 'frame', state: 'visible' }));
    await settle();
    expect(technician.getState()).toMatchObject({
      customer: { control: true, features: [], version: null },
      share: null,
      frame: 'visible',
    });
    technician.ask('control');
    const [request] = (a as FakeChannel).ofType<{ id: string }>('request');
    b.send(JSON.stringify({ type: 'decision', kind: 'control', id: request!.id, allow: true }));
    await settle();
    expect(technician.act(click)).toBe(true);
    expect(technician.act({ kind: 'text', text: 'hola' })).toBe(false);
    technician.askForDisplay(2);
    technician.askToShareAgain();
    technician.setTalking(true);
    technician.point({ x: 0.5, y: 0.5 });
    expect((a as FakeChannel).sent.map((m) => (m as { type: string }).type)).toEqual([
      'hello',
      'request',
      'input',
    ]);
  });

  it('0.3 on the technician’s side: its actions carry no time and still work', async () => {
    const { tools, done } = fakeTools();
    const { customer, a } = setUp(twoMonitors(tools));
    await settle();
    const id = crypto.randomUUID();
    a.send(JSON.stringify({ type: 'request', kind: 'control', id }));
    await settle();
    await allow(customer);
    a.send(JSON.stringify({ type: 'input', id, input: click }));
    await settle();
    expect(done).toHaveLength(1);
  });
});
