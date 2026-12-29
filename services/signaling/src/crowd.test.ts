import { type IncomingMessage } from 'node:http';

import { expect, it } from 'vitest';

import { addressOf, Crowd } from './crowd';

const from = (remoteAddress: string, forwarded?: string) =>
  ({
    headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
    socket: { remoteAddress },
  }) as unknown as IncomingMessage;

it('believes the proxy and not the caller about where they are', () => {
  expect(addressOf(from('203.0.113.7'))).toBe('203.0.113.7');
  expect(addressOf(from('172.18.0.2', '198.51.100.4'))).toBe('198.51.100.4');
  expect(addressOf(from('172.18.0.2', '10.9.9.9, 198.51.100.4'))).toBe('198.51.100.4');
  expect(addressOf(from('::ffff:127.0.0.1'))).toBe('::ffff:127.0.0.1');
});

it('takes a block of version 6 addresses as one', () => {
  const one = addressOf(from('2001:db8:1:2:aaaa::1'));
  expect(addressOf(from('2001:db8:1:2:bbbb::9'))).toBe(one);
  expect(addressOf(from('2001:db8:1:3:aaaa::1'))).not.toBe(one);
});

it('counts each address on its own, and forgets who has gone', () => {
  const crowd = new Crowd(2);
  const [ana, luis] = [from('203.0.113.7'), from('203.0.113.8')];
  const leave = crowd.enter(ana);
  crowd.enter(ana);
  expect([crowd.hasRoomFor(ana), crowd.hasRoomFor(luis)]).toEqual([false, true]);
  leave();
  expect(crowd.hasRoomFor(ana)).toBe(true);
});
