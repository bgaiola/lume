/**
 * How many times something may happen in a while. The other end is a program
 * that anybody can change, so what it sends is never without limit.
 */
export class Quota {
  private since = 0;
  private used = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs = 10_000,
  ) {}

  /** Whether one more would fit. */
  get open(): boolean {
    this.renew();
    return this.used < this.limit;
  }

  /** One more. Answers whether it fits. */
  take(): boolean {
    const fits = this.open;
    this.used += 1;
    return fits;
  }

  private renew(): void {
    const now = Date.now();
    // Somebody may also have put the clock back.
    if (now - this.since > this.windowMs || now < this.since) {
      this.since = now;
      this.used = 0;
    }
  }
}
