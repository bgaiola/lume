import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chatMemory, forgetSession, rememberedSeat, rememberSeat } from '@/session/memory';

class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? (this[key] as string) : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2027-01-11T09:00:00Z') });
  vi.stubGlobal('localStorage', new FakeStorage());
  vi.stubGlobal('sessionStorage', new FakeStorage());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what this device remembers of a session', () => {
  it('gives the seat back while the session can still be alive', () => {
    rememberSeat('ABC23', { token: 'uno', inside: true });
    expect(rememberedSeat('ABC23')).toEqual({ token: 'uno', inside: true });
    expect(rememberedSeat('XYZ89')).toBeNull();
    vi.advanceTimersByTime(6 * 60 * 60_000 + 1);
    expect(rememberedSeat('ABC23')).toBeNull();
  });

  it('throws away the old ones, and touches nothing else', () => {
    localStorage.setItem('lume-auth', 'de otra cosa');
    rememberSeat('ABC23', { token: 'uno', inside: false });
    vi.advanceTimersByTime(7 * 60 * 60_000);
    rememberSeat('XYZ89', { token: 'dos', inside: false });
    expect(Object.keys(localStorage).sort()).toEqual(['lume-auth', 'lume-seat-XYZ89']);
  });

  it('forgets the seat and the conversation together', () => {
    rememberSeat('ABC23', { token: 'uno', inside: true });
    chatMemory('ABC23').save('hola');
    expect(chatMemory('ABC23').load()).toBe('hola');
    forgetSession('ABC23');
    expect(rememberedSeat('ABC23')).toBeNull();
    expect(chatMemory('ABC23').load()).toBeNull();
  });

  it('works without a memory, as inside another page', () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => rememberSeat('ABC23', { token: 'uno', inside: true })).not.toThrow();
    expect(rememberedSeat('ABC23')).toBeNull();
    expect(chatMemory('ABC23').load()).toBeNull();
  });

  it('does not trust what it finds damaged', () => {
    localStorage.setItem('lume-seat-ABC23', '{"token":5}');
    expect(rememberedSeat('ABC23')).toBeNull();
    localStorage.setItem('lume-seat-ABC23', 'no es nada');
    expect(rememberedSeat('ABC23')).toBeNull();
  });
});
