import { type Readable } from 'node:stream';

import { StreamableFile } from '@nestjs/common';

/** A JSON document that the browser saves, with today's date in its name. */
export function jsonDownload(content: Readable, name: string): StreamableFile {
  const today = new Date().toISOString().slice(0, 10);
  return new StreamableFile(content, {
    type: 'application/json; charset=utf-8',
    disposition: `attachment; filename="${name}-${today}.json"`,
  });
}
