import { language } from '@lume/ui';

import { noteHighlights } from './note-highlights';

/** How long the model may think. Phrases are better than more waiting. */
const patienceMs = 30_000;

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
/** A browser without a model for this language says so, and then there are phrases. */
const settings = () =>
  ({
    type: 'key-points',
    format: 'plain-text',
    length: 'short',
    expectedInputLanguages: [language()],
    outputLanguage: language(),
  }) as const;
type Settings = ReturnType<typeof settings>;

interface LocalModel {
  summarize(text: string, options: { signal: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface Summarizer {
  availability(options: Settings): Promise<Availability>;
  create(options: Settings & { signal: AbortSignal }): Promise<LocalModel>;
}

const engine = (): Summarizer | undefined => (globalThis as { Summarizer?: Summarizer }).Summarizer;

/**
 * Who writes the draft. `model`: the one inside this browser, when it is
 * already here. Bringing it takes gigabytes, and nobody expects that from this
 * button. `phrases`: the most telling sentences are picked. The notes never
 * leave this computer for it.
 */
export type SummaryWriter = 'model' | 'phrases';

export async function summaryWriter(): Promise<SummaryWriter> {
  try {
    return (await engine()?.availability(settings())) === 'available' ? 'model' : 'phrases';
  } catch {
    return 'phrases';
  }
}

/**
 * Where a draft goes: under what somebody has written, or in the place of an
 * earlier draft that is still as it was.
 */
export function placeDraft(
  summary: string,
  { before, draft, limit }: { before: string; draft: string; limit: number },
): { summary: string; placed: string } {
  const written = before && summary.endsWith(before) ? summary.slice(0, -before.length) : summary;
  const above = written.trim() ? `${written.trimEnd()}\n\n` : '';
  const placed = draft.slice(0, Math.max(0, limit - above.length)).trimEnd();
  return { summary: placed ? above + placed : summary, placed: placed || before };
}

/** There is always a draft, unless whoever asked for it stops it with `signal`. */
export async function draftSummary(
  notes: string,
  writer: SummaryWriter,
  signal: AbortSignal,
): Promise<string> {
  const maker = engine();
  if (writer === 'phrases' || !maker) {
    return noteHighlights(notes);
  }
  const inTime = AbortSignal.any([signal, AbortSignal.timeout(patienceMs)]);
  let model: LocalModel | undefined;
  try {
    model = await maker.create({ ...settings(), signal: inTime });
    return await model.summarize(notes.trim(), { signal: inTime });
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return noteHighlights(notes);
  } finally {
    model?.destroy();
  }
}
