import { type ChatMemory } from '@lume/webrtc';

/**
 * What this device remembers of a session while it is open: its seat, to come
 * back to it after reloading or restarting, and the conversation. Storage may
 * be forbidden, for example inside another page. Then nothing is remembered.
 */
export interface Seat {
  token: string;
  /** The page went away without the person having left the session. */
  inside: boolean;
}

const seatPrefix = 'lume-seat-';
const chatKey = (code: string) => `lume-chat-${code}`;
/** No session lasts longer. */
const seatLifeMs = 6 * 60 * 60_000;

function attempt<T>(action: () => T): T | null {
  try {
    return action();
  } catch {
    return null;
  }
}

function read(key: string): (Seat & { at: number }) | null {
  const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null;
  return typeof saved?.token === 'string' &&
    typeof saved.at === 'number' &&
    Date.now() - saved.at < seatLifeMs
    ? { token: saved.token, inside: saved.inside === true, at: saved.at }
    : null;
}

export function rememberSeat(code: string, seat: Seat): void {
  attempt(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(seatPrefix) && !read(key)) {
        localStorage.removeItem(key);
      }
    }
    localStorage.setItem(seatPrefix + code, JSON.stringify({ ...seat, at: Date.now() }));
  });
}

export const rememberedSeat = (code: string): Seat | null =>
  attempt(() => {
    const seat = read(seatPrefix + code);
    return seat && { token: seat.token, inside: seat.inside };
  });

/** The session this device was in when it was turned off, or its window closed. */
export const interruptedSession = (): string | null =>
  attempt(() => {
    const [last] = Object.keys(localStorage)
      .filter((key) => key.startsWith(seatPrefix))
      .map((key) => ({ code: key.slice(seatPrefix.length), seat: attempt(() => read(key)) }))
      .filter(({ seat }) => seat?.inside)
      .sort((a, b) => (b.seat?.at ?? 0) - (a.seat?.at ?? 0));
    return last?.code ?? null;
  });

export function forgetSession(code: string): void {
  attempt(() => localStorage.removeItem(seatPrefix + code));
  attempt(() => sessionStorage.removeItem(chatKey(code)));
}

export const chatMemory = (code: string): ChatMemory => ({
  load: () => attempt(() => sessionStorage.getItem(chatKey(code))),
  save: (text) => sessionStorage.setItem(chatKey(code), text),
});
