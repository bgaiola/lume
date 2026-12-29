import { type SessionDetailResponse, type UpdateSessionRequest } from '@lume/protocol';
import { t } from '@lume/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

const restMs = 1_200;
const retryMs = 8_000;
const notesLimit = 20_000;

export type SaveNotes = (changes: UpdateSessionRequest) => Promise<unknown>;

export interface NotesState {
  text: string;
  status: 'idle' | 'saving' | 'saved' | 'failed';
  write: (text: string) => void;
  /** Save now whatever is not saved yet. */
  flush: () => Promise<void>;
}

/** The technician's notes, saved by themselves while they write. */
export function useNotes(detail: SessionDetailResponse | undefined, save: SaveNotes): NotesState {
  const [text, setText] = useState('');
  const [status, setStatus] = useState<NotesState['status']>('idle');
  const latest = useRef({ text: '', saved: '', touched: false });
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const saving = useRef<Promise<void>>(Promise.resolve());
  const saver = useRef(save);
  saver.current = save;

  useEffect(() => {
    // What was saved on an earlier visit, unless they have already begun to write.
    if (detail && !latest.current.touched) {
      const saved = detail.notes ?? '';
      latest.current = { text: saved, saved, touched: false };
      setText(saved);
    }
  }, [detail]);

  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    saving.current = saving.current.then(async () => {
      const { text: wanted, saved } = latest.current;
      if (wanted === saved) {
        return;
      }
      setStatus('saving');
      try {
        await saver.current({ notes: wanted || null });
        latest.current.saved = wanted;
        setStatus(latest.current.text === wanted ? 'saved' : 'saving');
      } catch {
        setStatus('failed');
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void flush(), retryMs);
      }
    });
    return saving.current;
  }, []);

  const write = useCallback(
    (next: string) => {
      latest.current = { ...latest.current, text: next, touched: true };
      setText(next);
      setStatus('saving');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), restMs);
    },
    [flush],
  );

  // Leaving the page or the room does not lose the last words.
  useEffect(() => () => void flush().finally(() => clearTimeout(timer.current)), [flush]);

  return { text, status, write, flush };
}

export function NotesPanel({ notes }: { notes: NotesState }): JSX.Element {
  const id = useId();
  const { text, status, write } = notes;
  return (
    <div className="notes">
      <label htmlFor={id} className="font-semibold">
        {t('Notas del técnico')}
      </label>
      <p className="text-sm text-ink-secondary">
        {t('Quedan en el historial de tu empresa. El cliente no las ve.')}
      </p>
      <textarea
        id={id}
        className="field"
        value={text}
        maxLength={notesLimit}
        onChange={(event) => write(event.target.value)}
      />
      <p role="status" className="min-h-5 text-sm text-ink-secondary">
        {status === 'saving' && t('Guardando…')}
        {status === 'saved' && t('Guardado.')}
        {status === 'failed' && (
          <span className="text-danger">
            {t('Aún no se han podido guardar. Se seguirá intentando.')}
          </span>
        )}
      </p>
    </div>
  );
}
