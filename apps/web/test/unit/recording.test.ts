import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Recording } from '../../src/room/recording';

const disk = vi.hoisted(() => ({
  /** Pieces that fit in each file. */
  room: Infinity,
  files: [] as { pieces: Blob[]; discarded: boolean }[],
}));
vi.mock('@lume/ui', () => ({
  // It keeps what it could not write, as the real one does.
  scratchFile: async () => {
    const file = { pieces: [] as Blob[], discarded: false };
    disk.files.push(file);
    return {
      write: async (piece: Blob) => {
        file.pieces.push(piece);
        if (file.pieces.length > disk.room) {
          throw new DOMException('The disk is full', 'QuotaExceededError');
        }
      },
      finish: async () => new Blob(file.pieces),
      discard: async () => {
        file.discarded = true;
      },
    };
  },
}));

class FakeStream {
  constructor(private readonly tracks: unknown[] = []) {}
  getVideoTracks(): unknown[] {
    return this.tracks;
  }
}

let broken = false;
let recorders: FakeRecorder[] = [];
class FakeRecorder extends EventTarget {
  static isTypeSupported = (): boolean => true;
  state = 'inactive';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    readonly stream: FakeStream,
    { mimeType }: { mimeType: string },
  ) {
    super();
    if (broken) {
      throw new DOMException('Nothing to record', 'NotSupportedError');
    }
    this.mimeType = mimeType;
    recorders.push(this);
  }
  start(): void {
    this.state = 'recording';
  }
  give(text: string): void {
    this.ondataavailable?.({ data: new Blob([text]) });
  }
  stop(): void {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.give('[end]');
      this.dispatchEvent(new Event('stop'));
    });
  }
}

beforeEach(() => {
  broken = false;
  recorders = [];
  disk.room = Infinity;
  disk.files = [];
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);
});
afterEach(() => vi.unstubAllGlobals());

function setUp(tracks: unknown[] = []) {
  const recording = new Recording();
  const saved: { file: Blob; part: number }[] = [];
  const over: { cut: boolean; kept: boolean }[] = [];
  recording.on('saved', (one) => saved.push(one));
  recording.on('over', (one) => over.push(one));
  const video = Object.assign(new EventTarget(), { videoWidth: 800, videoHeight: 600 });
  const start = async () => {
    const before = recorders.length;
    recording.start(new FakeStream(tracks) as unknown as MediaStream, video as never, false);
    if (!broken) {
      await vi.waitFor(() => expect(recorders).toHaveLength(before + 1));
      await recording.settled();
    }
    return recorders.at(-1)!;
  };
  return { recording, saved, over, start };
}

it('ends with a file and says so once', async () => {
  const { recording, saved, over, start } = setUp();
  const recorder = await start();
  recorder.give('a');
  recorder.give('b');
  recording.stop();
  recording.stop();
  await recording.settled();
  expect(await saved[0]!.file.text()).toBe('ab[end]');
  expect(over).toEqual([{ cut: false, kept: true }]);
  expect(recording.getState().status).toBe('idle');
});

it('keeps all that there is when the disk is full, and can record again', async () => {
  const { recording, saved, over, start } = setUp();
  disk.room = 2;
  const recorder = await start();
  for (const piece of ['a', 'b', 'c']) {
    recorder.give(piece);
  }
  await vi.waitFor(() => expect(over).toEqual([{ cut: true, kept: true }]));
  expect(await saved[0]!.file.text()).toBe('abc[end]');
  expect(recording.getState().status).toBe('idle');

  disk.room = Infinity;
  (await start()).give('later');
  recording.stop();
  await recording.settled();
  expect(await saved[1]!.file.text()).toBe('later[end]');
  expect(over).toEqual([
    { cut: true, kept: true },
    { cut: false, kept: true },
  ]);
});

it('says that there is nothing when the browser cannot record this', async () => {
  const { recording, saved, over, start } = setUp();
  broken = true;
  await start();
  await vi.waitFor(() => expect(over).toEqual([{ cut: true, kept: false }]));
  expect(saved).toEqual([]);
  expect(recording.getState().status).toBe('idle');
  broken = false;
  await start();
  expect(recording.getState().status).toBe('recording');
  recording.stop();
});

it('leaves nothing on the disk once nobody can reach it', async () => {
  const { recording, start } = setUp();
  (await start()).give('a');
  recording.stop();
  await recording.settled();
  expect(disk.files.map(({ discarded }) => discarded)).toEqual([false]);
  recording.discard();
  await vi.waitFor(() => expect(disk.files[0]!.discarded).toBe(true));
});

it('never puts pictures of two sizes in one file, whoever hears of it first', async () => {
  interface Picture {
    displayWidth: number;
    displayHeight: number;
    close: () => void;
  }
  // As Chrome does it: each picture goes through the page before it gets to the recorder.
  const open = new Set<ReadableStreamDefaultController<Picture>>();
  vi.stubGlobal(
    'MediaStreamTrackProcessor',
    class {
      private controller?: ReadableStreamDefaultController<Picture>;
      readable = new ReadableStream<Picture>({
        start: (controller) => {
          this.controller = controller;
          open.add(controller);
        },
        cancel: () => void open.delete(this.controller!),
      });
    },
  );
  vi.stubGlobal(
    'MediaStreamTrackGenerator',
    class {
      got: string[] = [];
      writable = new WritableStream<Picture>({
        write: (picture) => void this.got.push(`${picture.displayWidth}`),
      });
    },
  );
  const closed: number[] = [];
  const arrive = async (...widths: number[]) => {
    for (const width of widths) {
      for (const controller of open) {
        const close = () => void closed.push(width);
        controller.enqueue({ displayWidth: width, displayHeight: 50, close });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const got = (recorder: FakeRecorder) =>
    (recorder.stream.getVideoTracks()[0] as { got: string[] }).got.join();

  const { recording, saved, start } = setUp([{}]);
  const first = await start();
  await arrive(100, 100);
  expect(first.state).toBe('recording');
  await arrive(90, 80, 100);
  expect(first.state).toBe('inactive');
  expect(got(first)).toBe('100,100,100');
  expect(closed).toEqual([90, 80]);

  await vi.waitFor(() => expect(recorders).toHaveLength(2), { timeout: 2_000 });
  await recording.settled();
  await arrive(80, 80);
  expect(got(recorders[1]!)).toBe('80,80');
  expect(got(first)).toBe('100,100,100');
  recording.stop();
  await recording.settled();
  expect(saved.map(({ part }) => part)).toEqual([1, 2]);
  // Nothing is left going through the page.
  expect(open.size).toBe(0);
});
