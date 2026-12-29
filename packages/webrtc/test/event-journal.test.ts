import { type ReportedSessionEvent } from '@lume/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { EventJournal, type ReportResult } from '../src/event-journal';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setUp(answers: (ReportResult | 'throw')[]) {
  const batches: ReportedSessionEvent[][] = [];
  const report = vi.fn(async (events: ReportedSessionEvent[]) => {
    batches.push(events);
    const answer = answers.shift() ?? 'saved';
    if (answer === 'throw') {
      throw new Error('offline');
    }
    return answer;
  });
  return { journal: new EventJournal(report), report, batches };
}

it('gathers what happens together into one report', async () => {
  const { journal, batches } = setUp([]);
  journal.record('SHARE_STARTED', { source: 'window' });
  journal.record('CONTROL_ALLOWED');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(batches.map((batch) => batch.map(({ kind }) => kind))).toEqual([
    ['SHARE_STARTED', 'CONTROL_ALLOWED'],
  ]);
});

it('keeps trying with the same events, in order, until they are saved', async () => {
  const { journal, batches } = setUp(['throw', 'retry', 'saved']);
  journal.record('CONTROL_ALLOWED');
  await vi.advanceTimersByTimeAsync(1_000);
  journal.record('CONTROL_ENDED');
  await vi.advanceTimersByTimeAsync(60_000);
  const [first] = batches[0]!;
  expect(batches.at(-1)?.map(({ kind }) => kind)).toEqual(['CONTROL_ALLOWED', 'CONTROL_ENDED']);
  expect(batches.every((batch) => batch[0]?.id === first?.id)).toBe(true);
  expect(batches).toHaveLength(3);
});

it('does not insist with something that will never be accepted', async () => {
  const { journal, report } = setUp(['refused']);
  journal.record('CONTROL_ALLOWED');
  await vi.advanceTimersByTimeAsync(120_000);
  expect(report).toHaveBeenCalledTimes(1);
});

it('sends what is left when the page closes', async () => {
  const { journal, report } = setUp([]);
  journal.record('SHARE_STOPPED');
  journal.close();
  expect(report).toHaveBeenCalledWith(expect.any(Array), { closing: true });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(report).toHaveBeenCalledTimes(1);
});
