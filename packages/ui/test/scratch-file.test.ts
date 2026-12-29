import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The disk space of a browser, as far as this needs it. */
function fakeDisk(files: Map<string, string>, openPages: string[] = []) {
  const file = (name: string) => ({
    createWritable: () => {
      const pieces: BlobPart[] = [];
      return Promise.resolve({
        write: (piece: BlobPart) => {
          pieces.push(piece);
          return Promise.resolve();
        },
        close: async () => {
          files.set(name, await new Blob(pieces).text());
        },
        abort: () => Promise.resolve(),
      });
    },
    getFile: () => Promise.resolve(new Blob([files.get(name) ?? ''])),
  });
  const folder = {
    async *keys() {
      yield* [...files.keys()];
    },
    getFileHandle: (name: string) => {
      files.set(name, '');
      return Promise.resolve(file(name));
    },
    removeEntry: (name: string) => {
      files.delete(name);
      return Promise.resolve();
    },
  };
  return {
    storage: {
      getDirectory: () => Promise.resolve({ getDirectoryHandle: () => Promise.resolve(folder) }),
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
    const files = new Map<string, string>();
    vi.stubGlobal('navigator', fakeDisk(files));
    const { scratchFile } = await freshModule();
    const file = await scratchFile();
    await file.write(bytes('uno '));
    await file.write(new Blob(['dos']));
    expect(await (await file.finish()).text()).toBe('uno dos');
    expect([...files.values()]).toEqual(['uno dos']);
  });

  it('leaves nothing on disk when it is given up', async () => {
    const files = new Map<string, string>();
    vi.stubGlobal('navigator', fakeDisk(files));
    const { scratchFile } = await freshModule();
    const file = await scratchFile();
    await file.write(bytes('a medias'));
    await file.discard();
    expect(files.size).toBe(0);
  });

  it('removes what a closed page left behind, and not what an open one is using', async () => {
    const files = new Map([
      ['closed.1', 'vieja'],
      ['open.1', 'en uso'],
    ]);
    vi.stubGlobal('navigator', fakeDisk(files, ['lume-scratch-open', 'something-else']));
    const { scratchFile } = await freshModule();
    await scratchFile();
    expect(files.has('closed.1')).toBe(false);
    expect(files.get('open.1')).toBe('en uso');
  });

  it('goes on in memory when the browser gives no disk space', async () => {
    vi.stubGlobal('navigator', {
      storage: { getDirectory: () => Promise.reject(new Error('not here')) },
    });
    const { scratchFile } = await freshModule();
    const file = await scratchFile();
    await file.write(bytes('sin '));
    await file.write(bytes('disco'));
    expect(await (await file.finish()).text()).toBe('sin disco');
  });
});
