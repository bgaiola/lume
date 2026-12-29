import { type FileSink, type Transfer } from '@lume/webrtc';

import { saveFile } from './save-file';
import { scratchFile, type ScratchFile } from './scratch-file';

/** Files that have arrived and wait in the browser until this person saves them. */
export class ReceivedFiles {
  private readonly files = new Map<string, { name: string; scratch: ScratchFile; file: Blob }>();
  private readonly pending = new Set<string>();

  readonly openSink = async ({ id, name }: Transfer): Promise<FileSink> => {
    const scratch = await scratchFile();
    return {
      write: (bytes) => scratch.write(bytes),
      finish: async () => {
        this.files.set(id, { name, scratch, file: await scratch.finish() });
        this.pending.add(id);
      },
      cancel: () => scratch.discard(),
    };
  };

  /** How many have never been saved. */
  get unsaved(): number {
    return this.pending.size;
  }

  save({ id }: Pick<Transfer, 'id'>): void {
    const kept = this.files.get(id);
    if (kept) {
      this.pending.delete(id);
      saveFile(kept.file, kept.name);
    }
  }

  /** Every one that has never been saved. */
  saveRest(): void {
    for (const id of [...this.pending]) {
      this.save({ id });
    }
  }

  discard(): void {
    for (const { scratch } of this.files.values()) {
      void scratch.discard();
    }
    this.files.clear();
    this.pending.clear();
  }
}
