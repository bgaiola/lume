import { type FileSink, type Transfer } from '@lume/webrtc';

import { saveFile } from './save-file';
import { scratchFile } from './scratch-file';

/** Files that have arrived and wait in the browser until this person saves them. */
export class ReceivedFiles {
  private readonly files = new Map<string, Blob>();

  readonly openSink = async ({ id }: Transfer): Promise<FileSink> => {
    const file = await scratchFile();
    return {
      write: (bytes) => file.write(bytes),
      finish: async () => {
        this.files.set(id, await file.finish());
      },
      cancel: () => file.discard(),
    };
  };

  save({ id, name }: Transfer): void {
    const file = this.files.get(id);
    if (file) {
      saveFile(file, name);
    }
  }
}
