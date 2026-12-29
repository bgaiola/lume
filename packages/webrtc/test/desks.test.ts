import { type AssistanceKind, type ManualInput } from '@lume/protocol';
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

let now = 1_000;
beforeEach(() => {
  now = 1_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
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
  it('moves text only with permission, in both directions', async () => {
    const { tools } = fakeTools();
    const desks = setUp(twoMonitors(tools));
    const copied = vi.fn();
    desks.technician.on('clipboard', copied);
    await settle();
    desks.technician.sendClipboard('antes');
    desks.technician.readClipboard();
    await settle();
    expect(tools.writeClipboard).not.toHaveBeenCalled();
    expect(tools.readClipboard).not.toHaveBeenCalled();
    await grant(desks, 'clipboard');
    desks.technician.sendClipboard('hola');
    desks.technician.readClipboard();
    await settle();
    expect(tools.writeClipboard).toHaveBeenCalledWith(expect.any(String), 'hola');
    expect(copied).toHaveBeenCalledWith({ text: 'texto copiado' });
  });
});

it('writes the clipboard before the paste that follows it, and reads it after the copy', async () => {
  const { tools } = fakeTools();
  const desks = setUp(twoMonitors(tools));
  await settle();
  await grant(desks, 'control');
  await grant(desks, 'clipboard');
  const order: string[] = [];
  let written = (): void => undefined;
  tools.writeClipboard.mockImplementation(
    () =>
      new Promise((resolve) => {
        written = () => {
          order.push('written');
          resolve(undefined);
        };
      }),
  );
  tools.input.mockImplementation(async () => {
    order.push('pressed');
  });
  tools.readClipboard.mockImplementation(async () => {
    order.push('read');
    return 'x';
  });
  desks.technician.sendClipboard('hola');
  desks.technician.act({ kind: 'press', key: 'v', modifiers: ['control'] });
  desks.technician.readClipboard();
  await settle();
  expect(order).toEqual([]);
  written();
  await settle();
  expect(order).toEqual(['written', 'pressed', 'read']);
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
