import { language } from '@lume/ui';

import { noteHighlights } from './note-highlights';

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
  create(
    options: Settings & { signal: AbortSignal; monitor: (monitor: EventTarget) => void },
  ): Promise<LocalModel>;
}

const engine = (): Summarizer | undefined => (globalThis as { Summarizer?: Summarizer }).Summarizer;

/**
 * Who writes the draft. `model`: the one inside this browser. `download`: it
 * can be brought here first. `phrases`: there is none, so the most telling
 * sentences are picked. The notes never leave this computer for it.
 */
export type SummaryWriter = 'model' | 'download' | 'phrases';

export async function summaryWriter(): Promise<SummaryWriter> {
  try {
    const availability = await engine()?.availability(settings());
    if (availability === 'available') {
      return 'model';
    }
    return availability === 'downloadable' || availability === 'downloading'
      ? 'download'
      : 'phrases';
  } catch {
    return 'phrases';
  }
}

export async function draftSummary(
  notes: string,
  writer: SummaryWriter,
  { signal, onProgress }: { signal: AbortSignal; onProgress: (percent: number) => void },
): Promise<string> {
  const maker = engine();
  if (writer === 'phrases' || !maker) {
    return noteHighlights(notes);
  }
  const model = await maker.create({
    ...settings(),
    signal,
    monitor: (monitor) =>
      monitor.addEventListener('downloadprogress', (event) => {
        const { loaded, total } = event as ProgressEvent;
        // Newer versions report a fraction with no total.
        onProgress(Math.round((total ? loaded / total : loaded) * 100));
      }),
  });
  try {
    return await model.summarize(notes.trim(), { signal });
  } finally {
    model.destroy();
  }
}
