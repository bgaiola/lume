/** A file being put together in this browser, before anybody saves it. */
export interface ScratchFile {
  /** One after the other. When it fails, the piece is kept all the same. */
  write(piece: Uint8Array | Blob): Promise<void>;
  /** All that has been written, also after a failure. It can be read until it is discarded. */
  finish(): Promise<Blob>;
  discard(): Promise<void>;
}

const folderName = 'lume-scratch';
const lockPrefix = 'lume-scratch-';
const page = crypto.randomUUID();
let folder: Promise<FileSystemDirectoryHandle> | undefined;

/**
 * The browser puts a file on its disk when it is closed, and not before. So a
 * long one is made of sections, and only the open one is in memory as well.
 */
const sectionBytes = 8 * 1024 * 1024;

/** The browser's own disk space, which no other page or program can read. */
async function openFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getDirectoryHandle(folderName, { create: true });
  // Held until this page goes away. Other pages know by it that these files are in use.
  void navigator.locks.request(lockPrefix + page, () => new Promise(() => undefined));
  await removeLeftovers(handle);
  return handle;
}

/** What earlier visits left behind, unless their page is still open. */
async function removeLeftovers(handle: FileSystemDirectoryHandle): Promise<void> {
  const { held = [] } = await navigator.locks.query();
  const alive = new Set(held.map(({ name }) => name?.slice(lockPrefix.length)));
  for await (const name of handle.keys()) {
    const owner = name.split('.')[0];
    if (owner !== page && !alive.has(owner)) {
      await handle.removeEntry(name).catch(() => undefined);
    }
  }
}

/** For when a page opens: nobody can reach any more what a closed one had here. */
export async function clearScratch(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await removeLeftovers(await root.getDirectoryHandle(folderName));
  } catch {
    // There has never been anything, or this browser does not have the space.
  }
}

/** On disk where the browser allows it, so a long recording does not fill the memory. */
export async function scratchFile(): Promise<ScratchFile> {
  try {
    folder ??= openFolder();
    const file = new DiskFile(await folder);
    await file.open();
    return file;
  } catch {
    return inMemory();
  }
}

class DiskFile implements ScratchFile {
  private readonly names: string[] = [];
  private readonly sections: Blob[] = [];
  /** In the open section, which can still be lost. */
  private waiting: BlobPart[] = [];
  private waitingBytes = 0;
  private section: { handle: FileSystemFileHandle; out: FileSystemWritableFileStream } | null =
    null;
  private failed = false;

  constructor(private readonly directory: FileSystemDirectoryHandle) {}

  async open(): Promise<FileSystemWritableFileStream> {
    const name = `${page}.${crypto.randomUUID()}`;
    this.names.push(name);
    const handle = await this.directory.getFileHandle(name, { create: true });
    const out = await handle.createWritable();
    this.section = { handle, out };
    return out;
  }

  async write(piece: Uint8Array | Blob): Promise<void> {
    const part = piece as Blob | Uint8Array<ArrayBuffer>;
    this.waiting.push(part);
    this.waitingBytes += part instanceof Blob ? part.size : part.byteLength;
    if (this.failed) {
      throw new Error('There is no more room');
    }
    try {
      const out = this.section?.out ?? (await this.open());
      await out.write(part);
      if (this.waitingBytes >= sectionBytes) {
        await this.closeSection();
      }
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }

  async finish(): Promise<Blob> {
    if (!this.failed) {
      await this.closeSection().catch(() => undefined);
    }
    return new Blob([...this.sections, ...this.waiting]);
  }

  async discard(): Promise<void> {
    await this.section?.out.abort().catch(() => undefined);
    this.section = null;
    this.waiting = [];
    for (const name of this.names) {
      await this.directory.removeEntry(name).catch(() => undefined);
    }
  }

  private async closeSection(): Promise<void> {
    if (this.section) {
      const { handle, out } = this.section;
      await out.close();
      this.sections.push(await handle.getFile());
      this.section = null;
      this.waiting = [];
      this.waitingBytes = 0;
    }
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
