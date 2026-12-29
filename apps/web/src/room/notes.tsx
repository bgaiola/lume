import { type SessionDetailResponse, type UpdateSessionRequest } from '@lume/protocol';
import { t } from '@lume/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

const restMs = 1_200;
const retryMs = 8_000;
const notesLimit = 20_000;

export type SaveNotes = (changes: UpdateSessionRequest) => Promise<unknown>;

export interface NotesState {
  /** What was written on an earlier visit is here. Before that, writing would cover it. */
  ready: boolean;
  text: string;
  status: 'idle' | 'saving' | 'saved' | 'failed';
  write: (text: string) => void;
  /** Save now whatever is not saved yet. Answers whether everything is. */
  flush: () => Promise<boolean>;
}

/** The technician's notes, saved by themselves while they write. */
export function useNotes(detail: SessionDetailResponse | undefined, save: SaveNotes): NotesState {
  const [text, setText] = useState('');
  const [status, setStatus] = useState<NotesState['status']>('idle');
  const latest = useRef({ text: '', saved: '', touched: false });
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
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

  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    saving.current = saving.current.then(async () => {
      const { text: wanted, saved } = latest.current;
      if (wanted === saved) {
        return true;
      }
      setStatus('saving');
      try {
        await saver.current({ notes: wanted || null });
        latest.current.saved = wanted;
        setStatus(latest.current.text === wanted ? 'saved' : 'saving');
        return latest.current.text === wanted;
      } catch {
        setStatus('failed');
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void flush(), retryMs);
        return false;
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

  return { ready: detail !== undefined, text, status, write, flush };
}

export function NotesPanel({
  notes,
  retry,
}: {
  notes: NotesState;
  /** When what was written before could not be brought. */
  retry: (() => void) | null;
}): JSX.Element {
  const id = useId();
  const { ready, text, status, write } = notes;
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
        disabled={!ready}
        onChange={(event) => write(event.target.value)}
      />
      <p role="status" className="min-h-5 text-sm text-ink-secondary">
        {!ready &&
          (retry ? (
            <>
              <span className="text-danger">{t('No se han podido traer las notas.')}</span>{' '}
              <button type="button" className="text-link min-h-11" onClick={retry}>
                {t('Reintentar')}
              </button>
            </>
          ) : (
            t('Trayendo las notas…')
          ))}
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
