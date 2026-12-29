import { createHmac, randomInt } from 'node:crypto';

import { timingSafeEqualString } from './timing-safe-equal';

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const stepMs = 30_000;

/** 160 bits, in the letters that every application of codes reads. */
export const newAppSecret = (): string =>
  Array.from({ length: 32 }, () => letters[randomInt(letters.length)]).join('');

/** The code of one half minute. RFC 6238, with the only settings all of them understand. */
export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', bytesOf(secret)).update(counter).digest();
  const from = mac.readUInt8(mac.length - 1) & 15;
  return String((mac.readUInt32BE(from) & 0x7fff_ffff) % 1_000_000).padStart(6, '0');
}

/**
 * The half minute a code belongs to, or null when it is not a code of now.
 * The clock of a phone may be a little off, and people take their time to
 * type: the ones before and after are good too. None up to `after` is.
 */
export function stepOf(secret: string, code: string, after = -1): number | null {
  const now = Math.floor(Date.now() / stepMs);
  const steps = [now, now - 1, now + 1].filter((step) => step > after);
  return steps.find((step) => timingSafeEqualString(codeAt(secret, step), code)) ?? null;
}

function bytesOf(secret: string): Buffer {
  const bits = [...secret].map((letter) => letters.indexOf(letter).toString(2).padStart(5, '0'));
  const bytes = bits.join('').match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => parseInt(byte, 2)));
}
