/** No token of a session lasts longer. */
const memoryMs = 24 * 60 * 60 * 1000;

/** What is worth knowing about a session for as long as somebody can come with its token. */
export class Memory<T> {
  private readonly items = new Map<string, { value: T; until: number }>();

  of(sessionId: string): T | undefined {
    return this.items.get(sessionId)?.value;
  }

  keep(sessionId: string, value: T): void {
    const now = Date.now();
    for (const [id, { until }] of this.items) {
      if (until > now) {
        break; // Oldest first: the rest are still fresh.
      }
      this.items.delete(id);
    }
    this.items.delete(sessionId);
    this.items.set(sessionId, { value, until: now + memoryMs });
  }
}
