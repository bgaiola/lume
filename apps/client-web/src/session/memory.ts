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

function read(key: string): Seat | null {
  const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null;
  return typeof saved?.token === 'string' &&
    typeof saved.at === 'number' &&
    Date.now() - saved.at < seatLifeMs
    ? { token: saved.token, inside: saved.inside === true }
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
  attempt(() => read(seatPrefix + code));

export function forgetSession(code: string): void {
  attempt(() => localStorage.removeItem(seatPrefix + code));
  attempt(() => sessionStorage.removeItem(chatKey(code)));
}

export const chatMemory = (code: string): ChatMemory => ({
  load: () => attempt(() => sessionStorage.getItem(chatKey(code))),
  save: (text) => sessionStorage.setItem(chatKey(code), text),
});
