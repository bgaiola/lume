import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const megabyte = 1024 * 1024;

/** The disk space of a browser, as far as this needs it. */
function fakeDisk(
  files: Map<string, Blob>,
  { openPages = [], room = Infinity }: { openPages?: string[]; room?: number } = {},
) {
  let left = room;
  const file = (name: string) => ({
    createWritable: () => {
      const pieces: BlobPart[] = [];
      let broken = false;
      return Promise.resolve({
        write: (piece: Blob | Uint8Array<ArrayBuffer>) => {
          left -= piece instanceof Blob ? piece.size : piece.byteLength;
          if (left < 0) {
            broken = true;
            return Promise.reject(new DOMException('Full', 'QuotaExceededError'));
          }
          pieces.push(piece);
          return Promise.resolve();
        },
        close: () => {
          if (broken) {
            return Promise.reject(new TypeError('The stream is broken'));
          }
          files.set(name, new Blob(pieces));
          return Promise.resolve();
        },
        abort: () => Promise.resolve(),
      });
    },
    getFile: () => Promise.resolve(files.get(name)),
  });
  const folder = {
    async *keys() {
      yield* [...files.keys()];
    },
    getFileHandle: (name: string) => {
      files.set(name, new Blob());
      return Promise.resolve(file(name));
    },
    removeEntry: (name: string) => {
      files.delete(name);
      return Promise.resolve();
    },
  };
  const opened: string[] = [];
  return {
    opened,
    storage: {
      getDirectory: () =>
        Promise.resolve({
          getDirectoryHandle: (name: string, options?: { create?: boolean }) => {
            if (!options?.create && files.size === 0) {
              return Promise.reject(new DOMException('Nothing', 'NotFoundError'));
            }
            opened.push(name);
            return Promise.resolve(folder);
          },
        }),
    },
    locks: {
      request: () => new Promise(() => undefined),
      query: () => Promise.resolve({ held: openPages.map((name) => ({ name })) }),
    },
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const freshModule = () => import('../src/scratch-file');

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('a file being put together', () => {
  it('is written to disk and read back whole', async () => {
    const files = new Map<string, Blob>();
    vi.stubGlobal('navigator', fakeDisk(files));
    const { scratchFile } = await freshModule();
    const file = await scratchFile();
    await file.write(bytes('uno '));
    await file.write(new Blob(['dos']));
    expect(await (await file.finish()).text()).toBe('uno dos');
    expect(await Promise.all([...files.values()].map((blob) => blob.text()))).toEqual(['uno dos']);
  });

  it('is safe on disk as it grows, in order', async () => {
    const files = new Map<string, Blob>();
    vi.stubGlobal('navigator', fakeDisk(files));
    const { scratchFile } = await freshModule();
    const file = await scratchFile();
    for (let part = 0; part < 20; part += 1) {
      await file.write(new Uint8Array(megabyte).fill(part));
    }
    const safe = [...files.values()].reduce((total, { size }) => total + size, 0);
    expect(safe).toBeGreaterThanOrEqual(16 * megabyte);
    const whole = new Uint8Array(await (await file.finish()).arrayBuffer());
    expect(whole.length).toBe(20 * megabyte);
    expect([0, 7, 8, 19].map((part) => whole[part * megabyte])).toEqual([0, 7, 8, 19]);
  });

  it('keeps everything it was given when the disk fills up', async () => {
    const files = new Map<string, Blob>();
    vi.stubGlobal('navigator', fakeDisk(files, { room: 10 * megabyte }));
    const { scratchFile } = await freshModule();
    const file = await scratchFile();
    let failures = 0;
    for (let part = 0; part < 12; part += 1) {
      await file.write(new Uint8Array(megabyte).fill(part)).catch(() => (failures += 1));
    }
    expect(failures).toBe(2);
    const whole = new Uint8Array(await (await file.finish()).arrayBuffer());
    expect(whole.length).toBe(12 * megabyte);
    expect([0, 9, 10, 11].map((part) => whole[part * megabyte])).toEqual([0, 9, 10, 11]);
  });

  it('leaves nothing on disk when it is given up, or no longer needed', async () => {
    const files = new Map<string, Blob>();
    vi.stubGlobal('navigator', fakeDisk(files));
    const { scratchFile } = await freshModule();
    const unfinished = await scratchFile();
    await unfinished.write(bytes('a medias'));
    await unfinished.discard();
    expect(files.size).toBe(0);
    const finished = await scratchFile();
    await finished.write(new Uint8Array(9 * megabyte));
    await finished.write(bytes('final'));
    await finished.finish();
    expect(files.size).toBe(2);
    await finished.discard();
    expect(files.size).toBe(0);
  });

  it('removes what a closed page left behind, and not what an open one is using', async () => {
    const files = new Map([
      ['closed.1', new Blob(['vieja'])],
      ['open.1', new Blob(['en uso'])],
    ]);
    const openPages = ['lume-scratch-open', 'something-else'];
    vi.stubGlobal('navigator', fakeDisk(files, { openPages }));
    const { scratchFile } = await freshModule();
    await scratchFile();
    expect(files.has('closed.1')).toBe(false);
    expect(await files.get('open.1')?.text()).toBe('en uso');
  });

  it('goes on in memory when the browser gives no disk space', async () => {
    vi.stubGlobal('navigator', {
      storage: { getDirectory: () => Promise.reject(new Error('not here')) },
    });
    const { clearScratch, scratchFile } = await freshModule();
    await clearScratch();
    const file = await scratchFile();
    await file.write(bytes('sin '));
    await file.write(bytes('disco'));
    expect(await (await file.finish()).text()).toBe('sin disco');
  });
});

describe('opening a page', () => {
  it('removes what a closed one left, without making anything new', async () => {
    const files = new Map([
      ['closed.1', new Blob(['vieja'])],
      ['open.1', new Blob(['en uso'])],
    ]);
    vi.stubGlobal('navigator', fakeDisk(files, { openPages: ['lume-scratch-open'] }));
    const { clearScratch } = await freshModule();
    await clearScratch();
    expect([...files.keys()]).toEqual(['open.1']);
  });

  it('does nothing where there has never been a file', async () => {
    const disk = fakeDisk(new Map());
    vi.stubGlobal('navigator', disk);
    const { clearScratch } = await freshModule();
    await clearScratch();
    expect(disk.opened).toEqual([]);
  });
});
