import {
  type ReportedSessionEvent,
  type SessionEventDetail,
} from '@lume/protocol';

/** `retry`: the server could not be reached. `refused`: it never will accept these. */
export type ReportResult = 'saved' | 'retry' | 'refused';
export type ReportEvents = (
  events: ReportedSessionEvent[],
  options: { closing: boolean },
) => Promise<ReportResult>;

const batchLimit = 50;
const queueLimit = 500;
const gatherMs = 800;
const longestWaitMs = 30_000;

/**
 * What happened in the session, for its record.
 *
 * Reported in small batches and tried again until the server has it. Each
 * event carries its own name, so a batch sent twice is recorded once.
 */
export class EventJournal {
  private queue: ReportedSessionEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending = false;
  private failures = 0;

  constructor(private readonly report: ReportEvents) {}

  record(kind: ReportedSessionEvent['kind'], detail?: SessionEventDetail): void {
    this.queue.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      kind,
      ...(detail ? { detail } : {}),
    });
    this.queue.splice(0, this.queue.length - queueLimit);
    this.schedule(gatherMs);
  }

  /** Last chance before the page goes away. */
  close(): void {
    clearTimeout(this.timer);
    if (this.queue.length > 0) {
      void this.report(this.queue.splice(0, batchLimit), { closing: true }).catch(() => undefined);
    }
  }

  private schedule(delay: number): void {
    if (this.sending) {
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  }

  private async flush(): Promise<void> {
    const batch = this.queue.slice(0, batchLimit);
    if (batch.length === 0) {
      return;
    }
    this.sending = true;
    const result = await this.report(batch, { closing: false }).catch(() => 'retry' as const);
    this.sending = false;
    if (result === 'retry') {
      this.failures += 1;
    } else {
      this.failures = 0;
      const done = new Set(batch.map(({ id }) => id));
      this.queue = this.queue.filter(({ id }) => !done.has(id));
    }
    if (this.queue.length > 0) {
      this.schedule(Math.min(longestWaitMs, gatherMs * 2 ** this.failures));
    }
  }
}
