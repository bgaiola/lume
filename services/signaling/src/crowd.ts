import { type IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';

/**
 * How many connections each address has. The ones that have not shown a token
 * yet count too, so nobody alone can take all the room there is.
 */
export class Crowd {
  private readonly counts = new Map<string, number>();

  constructor(private readonly limit: number) {}

  hasRoomFor(request: IncomingMessage): boolean {
    return this.of(addressOf(request)) < this.limit;
  }

  /** Returns what to do when that connection is over. */
  enter(request: IncomingMessage): () => void {
    const address = addressOf(request);
    this.counts.set(address, this.of(address) + 1);
    return () => {
      const left = this.of(address) - 1;
      if (left > 0) {
        this.counts.set(address, left);
      } else {
        this.counts.delete(address);
      }
    };
  }

  private of(address: string): number {
    return this.counts.get(address) ?? 0;
  }
}

/**
 * Where a connection comes from. The proxy in front writes down the address it
 * sees at the end of the list. Whatever is before was written by the caller.
 */
export function addressOf({ headers, socket }: IncomingMessage): string {
  const seen = String(headers['x-forwarded-for'] ?? '')
    .split(',')
    .at(-1)
    ?.trim();
  const address = (seen || (socket.remoteAddress ?? '')).replace(/^::ffff:(?=\d+\.)/i, '');
  return isIPv6(address) ? block(address) : address;
}

/**
 * One home or office gets a whole block of version 6 addresses: whatever starts
 * with the same four groups. `::` stands for as many zeros as are missing.
 */
function block(address: string): string {
  const [head = [], tail = []] = address
    .split('::')
    .map((half) => half.split(':').filter((group) => group !== ''));
  const zeros = Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0');
  return [...head, ...zeros, ...tail]
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(':');
}
