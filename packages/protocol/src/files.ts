import { z } from 'zod';

/**
 * Sending files, in either direction, on a channel of its own.
 *
 * The person who receives always decides. Nothing is written before they say
 * yes, and the sender only ever picks files by hand. One file travels at a
 * time per direction: control messages are JSON, everything binary on the
 * channel is the next piece of the file that was started last.
 */
export const filesChannel = 'lume.files.v1';

/** Largest file. Both ends keep it in browser-managed storage while it travels. */
export const fileSizeLimit = 1024 * 1024 * 1024;
/** Small enough for every browser's data channel. */
export const fileChunkBytes = 16 * 1024;
/** The receiver confirms this often, so the sender can show real progress. */
export const fileAckBytes = 1024 * 1024;
/** Never more than this in flight without a confirmation. */
export const fileWindowBytes = 8 * 1024 * 1024;

const id = z.string().uuid();
const bytes = z.number().int().nonnegative().max(fileSizeLimit);

export const fileFailure = z.enum(['size', 'storage', 'read', 'lost']);
export type FileFailure = z.infer<typeof fileFailure>;

export const fileMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('file-offer'),
    id,
    name: z.string().min(1).max(255),
    size: bytes,
    /** Same file, same mark: lets the receiver continue a transfer that was cut. */
    mark: z.string().max(80),
  }),
  z.object({ type: z.literal('file-accept'), id, offset: bytes }),
  /** Everything binary after this belongs to this file, and nothing before it does. */
  z.object({ type: z.literal('file-start'), id, offset: bytes }),
  z.object({ type: z.literal('file-reject'), id }),
  z.object({ type: z.literal('file-ack'), id, received: bytes }),
  z.object({ type: z.literal('file-end'), id }),
  z.object({ type: z.literal('file-done'), id }),
  z.object({ type: z.literal('file-cancel'), id }),
  z.object({ type: z.literal('file-failed'), id, reason: fileFailure }),
]);
export type FileMessage = z.infer<typeof fileMessage>;

export function readFileMessage(data: unknown): FileMessage | null {
  if (typeof data !== 'string' || data.length > 2_048) {
    return null;
  }
  try {
    const result = fileMessage.safeParse(JSON.parse(data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

const reserved = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * A name that is safe to write on any system.
 *
 * The name comes from the other person's computer. Folders, control characters
 * and the invisible marks that can disguise an ending are removed, and Windows
 * device names get a prefix.
 */
export function safeFileName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? '';
  const clean = Array.from(last)
    .filter((char) => !/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/u.test(char))
    .join('')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (!clean || /^\.+$/.test(clean)) {
    return 'archivo';
  }
  const [stem = ''] = clean.split('.');
  const named = reserved.test(stem) ? `_${clean}` : clean;
  if (named.length <= 160) {
    return named;
  }
  const dot = named.lastIndexOf('.');
  const ending = dot > 0 && named.length - dot <= 16 ? named.slice(dot) : '';
  return named.slice(0, 160 - ending.length) + ending;
}

/**
 * Endings that only ever hold data: documents, pictures, sound, drawings and
 * machine files. A list of dangerous ones would always be missing the next
 * one, so everything that is not here comes with a warning.
 */
const passive = new Set(
  (
    'txt log csv tsv json xml yaml yml ini md rtf pdf docx xlsx pptx odt ods odp ' +
    'png jpg jpeg gif webp bmp tif tiff heic mp4 mov webm mkv avi mp3 wav m4a ogg ' +
    'dxf dwg step stp iges igs stl obj 3mf nc cnc tap gcode cix bpp xcs xxl mpr stk'
  ).split(' '),
);

/** Whether opening this file could start a program, judged by the name it is saved under. */
export function mayRunPrograms(name: string): boolean {
  const saved = safeFileName(name).toLowerCase();
  const dot = saved.lastIndexOf('.');
  return dot <= 0 || !passive.has(saved.slice(dot + 1));
}
