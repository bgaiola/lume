import { Quota } from './quota';

/** Ten times what anybody sends while they work, with files on their way too. */
const textLimit = 10_000;
/** The largest message that every browser can send, with something to spare. */
const sizeLimit = 250_000;

/**
 * Follow a channel until it closes, or until calling what this returns. It is
 * also closed when the other end sends without end: a page that does nothing
 * else but listen is a page where nobody can press "Leave".
 */
export function follow(
  channel: RTCDataChannel,
  on: { open(): void; message(data: unknown): void; close(): void },
): () => void {
  const texts = new Quota(textLimit);
  const receive = ({ data }: MessageEvent) => {
    if (typeof data === 'string' && !texts.take()) {
      channel.close();
      on.close();
      return;
    }
    on.message(data);
  };
  channel.addEventListener('open', on.open);
  channel.addEventListener('message', receive);
  channel.addEventListener('close', on.close);
  return () => {
    channel.removeEventListener('open', on.open);
    channel.removeEventListener('message', receive);
    channel.removeEventListener('close', on.close);
  };
}

/** A message ready to be sent, or null when no channel could carry it. */
export function pack(message: object): string | null {
  const text = JSON.stringify(message);
  // A letter takes three bytes at most, so only the long ones have to be measured.
  return text.length * 3 <= sizeLimit || new TextEncoder().encode(text).byteLength <= sizeLimit
    ? text
    : null;
}
