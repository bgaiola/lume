import { expect, it, vi } from 'vitest';

import { Microphone } from '../src/microphone';

class FakeTrack extends EventTarget {
  readyState = 'live';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

function setUp(send = vi.fn(async (_track: MediaStreamTrack | null) => undefined)) {
  const track = new FakeTrack();
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
  let answer = { allow: (): void => undefined, deny: (): void => undefined };
  const open = vi.fn(
    () =>
      new Promise<MediaStream>((resolve, reject) => {
        answer = { allow: () => resolve(stream), deny: () => reject(new Error('no')) };
      }),
  );
  const microphone = new Microphone({ send, open });
  const told: string[] = [];
  microphone.on('started', () => told.push('started'));
  microphone.on('stopped', () => told.push('stopped'));
  const status = () => microphone.getState().status;
  return { microphone, track, send, told, status, open, answer: () => answer };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

it('says it is on from the moment it listens, even if the connection takes its time', async () => {
  const { microphone, status, track, told, answer } = setUp(
    vi.fn(() => new Promise<undefined>(() => undefined)),
  );
  void microphone.talk();
  expect(status()).toBe('asking');
  expect(microphone.open).toBe(true);
  answer().allow();
  await tick();
  expect(status()).toBe('on');
  expect(microphone.open).toBe(true);
  microphone.hush();
  expect(status()).toBe('off');
  expect(microphone.open).toBe(false);
  expect(track.readyState).toBe('ended');
  expect(told).toEqual(['started', 'stopped']);
});

it('closes the microphone when the connection refuses it', async () => {
  const { microphone, status, track, told, answer } = setUp(
    vi.fn(async (sent: MediaStreamTrack | null) => {
      if (sent) {
        throw new Error('closed');
      }
      return undefined;
    }),
  );
  void microphone.talk();
  answer().allow();
  await tick();
  expect(status()).toBe('blocked');
  expect(track.readyState).toBe('ended');
  expect(told).toEqual(['started', 'stopped']);
});

it("never starts listening after changing one's mind", async () => {
  const { microphone, status, track, told, answer, send } = setUp();
  void microphone.talk();
  microphone.hush();
  answer().allow();
  await tick();
  expect(status()).toBe('off');
  expect(track.readyState).toBe('ended');
  expect(send).not.toHaveBeenCalled();
  expect(told).toEqual([]);
});

it('can be tried again after a refusal, and notices when it is unplugged', async () => {
  const { microphone, status, track, told, answer, open } = setUp();
  void microphone.talk();
  answer().deny();
  await tick();
  expect(status()).toBe('blocked');
  expect(microphone.open).toBe(false);
  void microphone.talk();
  answer().allow();
  await tick();
  expect(open).toHaveBeenCalledTimes(2);
  expect(status()).toBe('on');
  track.dispatchEvent(new Event('ended'));
  expect(status()).toBe('off');
  expect(told).toEqual(['started', 'stopped']);
});
