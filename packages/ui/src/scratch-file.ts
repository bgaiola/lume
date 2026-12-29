/** A file being put together in this browser, before anybody saves it. */
export interface ScratchFile {
  write(piece: Uint8Array | Blob): Promise<void>;
  /** The whole file. It can be read while this page is open. */
  finish(): Promise<Blob>;
  discard(): Promise<void>;
}

const folderName = 'lume-scratch';
const lockPrefix = 'lume-scratch-';
const page = crypto.randomUUID();
let folder: Promise<FileSystemDirectoryHandle> | undefined;

/**
 * The browser's own disk space, which no other page or program can read. What
 * earlier visits left behind is removed, unless their page is still open.
 */
async function openFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getDirectoryHandle(folderName, { create: true });
  // Held until this page goes away. Other pages know by it that these files are in use.
  void navigator.locks.request(lockPrefix + page, () => new Promise(() => undefined));
  const { held = [] } = await navigator.locks.query();
  const alive = new Set(held.map(({ name }) => name?.slice(lockPrefix.length)));
  for await (const name of handle.keys()) {
    const owner = name.split('.')[0];
    if (owner !== page && !alive.has(owner)) {
      await handle.removeEntry(name).catch(() => undefined);
    }
  }
  return handle;
}

/** On disk where the browser allows it, so a long recording does not fill the memory. */
export async function scratchFile(): Promise<ScratchFile> {
  try {
    folder ??= openFolder();
    const directory = await folder;
    const name = `${page}.${crypto.randomUUID()}`;
    const handle = await directory.getFileHandle(name, { create: true });
    const out = await handle.createWritable();
    return {
      write: (piece) => out.write(piece as Blob | Uint8Array<ArrayBuffer>),
      async finish() {
        await out.close();
        return handle.getFile();
      },
      async discard() {
        await out.abort().catch(() => undefined);
        await directory.removeEntry(name).catch(() => undefined);
      },
    };
  } catch {
    return inMemory();
  }
}

function inMemory(): ScratchFile {
  let pieces: Blob[] = [];
  return {
    write(piece) {
      // One blob inside another lets the browser move the finished part to disk.
      pieces.push(piece instanceof Blob ? piece : new Blob([new Uint8Array(piece)]));
      if (pieces.length >= 256) {
        pieces = [new Blob(pieces)];
      }
      return Promise.resolve();
    },
    finish: () => Promise.resolve(new Blob(pieces)),
    discard() {
      pieces = [];
      return Promise.resolve();
    },
  };
}
