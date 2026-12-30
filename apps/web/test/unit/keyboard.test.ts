import { manualInput, namedKeys } from '@lume/protocol';
import { describe, expect, it, vi } from 'vitest';

import { readKey, specialKeys, type KeyStroke } from '../../src/room/keyboard';

type Held = 'ctrl' | 'alt' | 'shift' | 'meta' | 'altgr';
const stroke = (key: string, ...held: Held[]): KeyStroke => ({
  key,
  ctrlKey: held.includes('ctrl'),
  altKey: held.includes('alt'),
  shiftKey: held.includes('shift'),
  metaKey: held.includes('meta'),
  isComposing: false,
  getModifierState: (name) => name === 'AltGraph' && held.includes('altgr'),
});
const windows = { here: 'other', there: 'other' } as const;
const fromMac = { here: 'mac', there: 'other' } as const;
const toMac = { here: 'other', there: 'mac' } as const;

describe('writing', () => {
  it.each(['a', 'Ñ', 'á', '€', '😀', '¿'])('%s is text', (key) => {
    expect(readKey(stroke(key), windows)).toEqual({ do: 'write' });
  });
  it('a dead key waits for the letter it goes with', () => {
    expect(readKey(stroke('Dead'), windows)).toEqual({ do: 'write' });
    expect(readKey({ ...stroke('a'), isComposing: true }, windows)).toEqual({ do: 'write' });
  });
  it('AltGr writes, even where the system reports it as Ctrl and Alt', () => {
    expect(readKey(stroke('@', 'altgr'), windows)).toEqual({ do: 'write' });
    expect(readKey(stroke('@', 'altgr', 'ctrl', 'alt'), windows)).toEqual({ do: 'write' });
    expect(readKey(stroke('Shift', 'altgr', 'ctrl', 'alt', 'shift'), windows)).toEqual({
      do: 'nothing',
    });
  });
  it('Option writes characters on a Mac', () => {
    expect(readKey(stroke('@', 'alt'), fromMac)).toEqual({ do: 'write' });
  });
});

describe('shortcuts', () => {
  it('carry their modifiers', () => {
    expect(readKey(stroke('S', 'ctrl', 'shift'), windows)).toEqual({
      do: 'press',
      key: 's',
      modifiers: ['control', 'shift'],
    });
    expect(readKey(stroke('f', 'alt'), windows)).toEqual({
      do: 'press',
      key: 'f',
      modifiers: ['alt'],
    });
    expect(readKey(stroke('ArrowLeft', 'shift'), windows)).toEqual({
      do: 'press',
      key: 'ArrowLeft',
      modifiers: ['shift'],
    });
  });
  it('use the main key of the computer they are for', () => {
    expect(readKey(stroke('z', 'meta'), fromMac)).toMatchObject({ modifiers: ['control'] });
    expect(readKey(stroke('z', 'ctrl'), toMac)).toMatchObject({ modifiers: ['meta'] });
    expect(readKey(stroke('z', 'meta'), { here: 'mac', there: 'mac' })).toMatchObject({
      modifiers: ['meta'],
    });
  });
  it('recognise the clipboard only when nothing else is held', () => {
    expect(readKey(stroke('v', 'ctrl'), windows)).toEqual({ do: 'paste' });
    expect(readKey(stroke('C', 'meta'), fromMac)).toEqual({ do: 'copy' });
    expect(readKey(stroke('v', 'ctrl', 'shift'), windows)).toMatchObject({ do: 'press', key: 'v' });
    expect(readKey(stroke('c', 'ctrl'), fromMac)).toMatchObject({ do: 'press', key: 'c' });
  });
  it('Escape goes to the other computer, and three keys together give control back', () => {
    expect(readKey(stroke('Escape'), windows)).toEqual({
      do: 'press',
      key: 'Escape',
      modifiers: [],
    });
    expect(readKey(stroke('Shift', 'ctrl', 'alt', 'shift'), windows)).toEqual({ do: 'let-go' });
    expect(readKey(stroke('Control', 'ctrl'), windows)).toEqual({ do: 'nothing' });
  });
});

it('those three are called as in the keyboard of whoever reads it', async () => {
  for (const [platform, keys] of [
    ['Win32', 'Ctrl + Alt + Mayús'],
    ['MacIntel', 'Control + Opción + Mayús'],
  ]) {
    vi.resetModules();
    vi.stubGlobal('navigator', { platform });
    const { lettingGo } = await import('../../src/room/keyboard');
    expect(lettingGo()).toBe(keys);
  }
  vi.unstubAllGlobals();
});

it('every special key is one the other side accepts', () => {
  for (const system of ['windows', 'macos', 'linux'] as const) {
    for (const { key, modifiers = [] } of specialKeys(system, true)) {
      expect(manualInput.safeParse({ kind: 'press', key, modifiers }).success).toBe(true);
      expect(key.length === 1 || (namedKeys as readonly string[]).includes(key)).toBe(true);
    }
  }
});

it('with one window shared, nothing that leads out of it is offered', () => {
  for (const system of ['windows', 'macos', 'linux'] as const) {
    const offered = specialKeys(system, false);
    expect(offered.length).toBeGreaterThan(3);
    for (const { key, modifiers = [] } of offered) {
      expect(modifiers).not.toContain('alt');
      expect(key).not.toBe('Meta');
      // On a Mac it is also the key of every ordinary shortcut.
      expect(modifiers.includes('meta') && !(system === 'macos' && 'wq'.includes(key))).toBe(false);
    }
  }
});
