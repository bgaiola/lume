import { describe, expect, it } from 'vitest';

import {
  clipboardTextLimit,
  needsInputFeature,
  readAssistance,
  readChat,
  typedTextLimit,
} from './assistance';
import { sessionCodeSchema } from './common';
import { mayRunPrograms, readFileMessage, safeFileName } from './files';
import { peerLeftEventSchema, signalingAuthSchema } from './signaling';

const id = '8b0f4a50-0c5e-4d0e-9a53-3c1b6a1f0e11';
const wire = (value: unknown) => JSON.stringify(value);

describe('an installed 0.3 application and this version', () => {
  // Copied from what 0.3.5 sends. If one of these stops parsing, customers who
  // have not updated can no longer be helped.
  it.each([
    { type: 'hello' },
    { type: 'ready', control: true },
    { type: 'frame', state: 'visible' },
    { type: 'request', kind: 'control', id },
    { type: 'decision', kind: 'record', id, allow: false },
    { type: 'stop', kind: 'capture', id },
    { type: 'input', id, input: { kind: 'move', x: 0.5, y: 0.5 } },
    { type: 'input', id, input: { kind: 'click', x: 0, y: 1, button: 'right' } },
    { type: 'input', id, input: { kind: 'key', key: 'Enter' } },
  ])('understands $type', (message) => {
    expect(readAssistance(wire(message))).toEqual(message);
  });

  it('gets messages it can read: the greeting fits in its 512 characters', () => {
    const hello = {
      type: 'hello',
      features: ['input', 'displays', 'clipboard', 'files', 'reshare', 'pointer', 'voice'],
    };
    expect(wire(hello).length).toBeLessThan(512);
  });

  it('is only sent the actions it knows', () => {
    expect(needsInputFeature({ kind: 'click', x: 0, y: 0, button: 'left' })).toBe(false);
    expect(needsInputFeature({ kind: 'text', text: 'hola' })).toBe(true);
    expect(needsInputFeature({ kind: 'wheel', x: 0, y: 0, dx: 0, dy: 1 })).toBe(true);
  });

  it('still joins: neither the instance nor the reason is required', () => {
    expect(
      signalingAuthSchema.safeParse({ role: 'client', token: 'x'.repeat(20), sessionCode: 'K7M2P' })
        .success,
    ).toBe(true);
    expect(peerLeftEventSchema.safeParse({ role: 'host', socketId: 'a' }).success).toBe(true);
  });
});

describe('a newer application and this version', () => {
  it('ignores features it has not heard of instead of the whole message', () => {
    expect(readAssistance(wire({ type: 'hello', features: ['input', 'telepathy'] }))).toEqual({
      type: 'hello',
      features: ['input'],
    });
  });

  it('ignores messages it has not heard of', () => {
    expect(readAssistance(wire({ type: 'dance' }))).toBeNull();
    expect(readChat(wire({ type: 'chat-sticker', id }))).toBeNull();
  });
});

describe('the clipboard', () => {
  it('carries the longest text, whatever it is made of', () => {
    for (const letter of ['a', 'ñ', '\n', '\u0001']) {
      const text = letter.repeat(clipboardTextLimit);
      expect(readAssistance(wire({ type: 'clipboard', id, text }))).toMatchObject({ text });
    }
  });

  it('gives a reason that a newer version may have invented', () => {
    const failed = wire({ type: 'clipboard-failed', id, reason: 'haunted' });
    expect(readAssistance(failed)).toMatchObject({ reason: 'unavailable' });
  });
});

describe('hostile messages', () => {
  it.each([
    ['not text', new ArrayBuffer(8)],
    ['not JSON', '{'],
    ['too long', wire({ type: 'hello', padding: 'x'.repeat(400_000) })],
    [
      'a clipboard text above the limit',
      wire({
        type: 'input',
        id,
        input: { kind: 'press', key: 'v' },
        clipboard: { id, text: 'x'.repeat(clipboardTextLimit + 1) },
      }),
    ],
    ['outside the screen', wire({ type: 'input', id, input: { kind: 'move', x: 1.2, y: 0 } })],
    ['not a number', '{"type":"input","id":"' + id + '","input":{"kind":"move","x":null,"y":0}}'],
    [
      'a wheel that never ends',
      wire({ type: 'input', id, input: { kind: 'wheel', x: 0, y: 0, dx: 0, dy: 9999 } }),
    ],
    [
      'too much text',
      wire({ type: 'input', id, input: { kind: 'text', text: 'x'.repeat(typedTextLimit + 1) } }),
    ],
    ['a permission without an id', wire({ type: 'decision', kind: 'control', allow: true })],
    ['a permission that does not exist', wire({ type: 'request', kind: 'everything', id })],
  ])('refuses %s', (_name, data) => {
    expect(readAssistance(data)).toBeNull();
  });

  it('refuses a file larger than the limit or without a proper size', () => {
    const offer = { type: 'file-offer', id, name: 'a.pdf' };
    expect(readFileMessage(wire({ ...offer, size: 10 }))).not.toBeNull();
    expect(readFileMessage(wire({ ...offer, size: 2 ** 40 }))).toBeNull();
    expect(readFileMessage(wire({ ...offer, size: -1 }))).toBeNull();
    expect(readFileMessage(wire({ ...offer, size: 1.5 }))).toBeNull();
  });
});

describe('names of received files', () => {
  it.each([
    ['informe.pdf', 'informe.pdf'],
    ['../../.ssh/authorized_keys', 'authorized_keys'],
    ['C:\\Windows\\System32\\drivers.txt', 'drivers.txt'],
    ['..', 'archivo'],
    ['', 'archivo'],
    ['CON.txt', '_CON.txt'],
    ['factura\u202Efdp.exe', 'facturafdp.exe'],
    ['plano:secreto.dxf', 'plano_secreto.dxf'],
    ['peligro.exe. . ', 'peligro.exe'],
    ['cocina  de   Ana.pdf', 'cocina de Ana.pdf'],
    ['a\u0000b.txt', 'ab.txt'],
    ['\u{1F600}.png', '\u{1F600}.png'],
  ])('%j becomes %j', (given, expected) => {
    expect(safeFileName(given)).toBe(expected);
  });

  it('shortens long names without losing the ending', () => {
    const name = safeFileName('x'.repeat(250) + '.pdf');
    expect(name).toHaveLength(160);
    expect(name.endsWith('.pdf')).toBe(true);
  });

  it.each(['plano.DXF', 'foto.jpg', 'programa.nc', 'pedido.xlsx', 'mueble.STK'])(
    'opens %s without a warning',
    (name) => expect(mayRunPrograms(name)).toBe(false),
  );

  it.each([
    'lume.exe',
    'actualizar.bat',
    'macro.xlsm',
    'pagina.html',
    'imagen.svg',
    'copia.zip',
    'sin_ending',
    '.bashrc',
    'factura.pdf.exe',
    'factura.exe.',
    'factura.exe\u200B',
    'factura.scr ',
    'algo.futuro',
  ])('warns about %s', (name) => expect(mayRunPrograms(name)).toBe(true));
});

it('session codes leave out the characters people confuse', () => {
  expect(sessionCodeSchema.safeParse('K7M2P').success).toBe(true);
  for (const wrong of ['K7M2O', 'K7M21', 'K7M2', 'K7M2PP', 'k7m2p!']) {
    expect(sessionCodeSchema.safeParse(wrong).success).toBe(false);
  }
});
