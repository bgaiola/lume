/** Two ends of a data channel, close enough to the real one for what is tested here. */
export class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'open';
  binaryType = 'blob';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  other!: FakeChannel;
  /** Everything sent from this end, for looking at what really left. */
  readonly sent: unknown[] = [];
  /** While true, messages wait, as they do when the network is cut. */
  held = false;
  private waiting: unknown[] = [];

  constructor(readonly label = 'test') {
    super();
  }

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 'open') {
      throw new DOMException('closed', 'InvalidStateError');
    }
    this.sent.push(typeof data === 'string' ? (JSON.parse(data) as unknown) : data);
    if (this.held) {
      this.waiting.push(data);
      this.bufferedAmount += typeof data === 'string' ? data.length : data.byteLength;
      return;
    }
    this.deliver(data);
  }

  release(): void {
    this.held = false;
    this.bufferedAmount = 0;
    this.waiting.splice(0).forEach((data) => this.deliver(data));
    this.dispatchEvent(new Event('bufferedamountlow'));
  }

  close(): void {
    for (const end of [this, this.other]) {
      if (end.readyState !== 'closed') {
        end.readyState = 'closed';
        end.dispatchEvent(new Event('close'));
      }
    }
  }

  ofType<T = Record<string, unknown>>(type: string): T[] {
    return this.sent.filter(
      (message) => (message as { type?: string } | null)?.type === type,
    ) as T[];
  }

  private deliver(data: unknown): void {
    queueMicrotask(() => {
      if (this.other.readyState === 'open') {
        this.other.dispatchEvent(new MessageEvent('message', { data }));
      }
    });
  }
}

export function channelPair(): [RTCDataChannel & FakeChannel, RTCDataChannel & FakeChannel] {
  const a = new FakeChannel();
  const b = new FakeChannel();
  a.other = b;
  b.other = a;
  return [a, b] as unknown as [RTCDataChannel & FakeChannel, RTCDataChannel & FakeChannel];
}

/** Let everything already on its way arrive. */
export async function settle(turns = 30): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}
