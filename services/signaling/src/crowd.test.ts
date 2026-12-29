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
  expect(addressOf(from('::ffff:203.0.113.7'))).toBe('203.0.113.7');
});

it.each([
  ['2001:db8:1:2:aaaa::1', '2001:db8:1:2:bbbb::9', '2001:db8:1:3:aaaa::1'],
  // The zeros that are not written count as well.
  ['2001:db8::a:0:0:1', '2001:db8::b:0:0:1', '2001:db8:0:1:a::1'],
  ['2001:db8::1', '2001:DB8:0:0::2', '2001:db9::1'],
  ['2001:db8:1::', '2001:0db8:0001:0:ffff:ffff:ffff:ffff', '2001:db8:1:1::'],
])('takes a block of version 6 addresses as one: %s', (one, same, another) => {
  expect(addressOf(from(same))).toBe(addressOf(from(one)));
  expect(addressOf(from(another))).not.toBe(addressOf(from(one)));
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
