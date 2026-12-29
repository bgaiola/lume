import { type SessionDetailResponse, type SessionOutcome } from '@lume/protocol';
import { FileList, t, Wordmark } from '@lume/ui';
import { type LumeDisconnectReason } from '@lume/webrtc';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';

import { TakesList, type Take } from './files-panel';
import { type NotesState, type SaveNotes } from './notes';
import { draftSummary, summaryWriter, type SummaryWriter } from './summary';
import { type TechnicianRoom } from './technician-room';
import { endings } from './words';

const outcomes: Record<SessionOutcome, () => string> = {
  RESOLVED: () => t('Resuelto'),
  PENDING: () => t('Queda algo pendiente'),
  UNRESOLVED: () => t('Sin resolver'),
};
const summaryLimit = 4_000;

/** The last thing the technician does with a session: say how it went. */
export function EndedRoom({
  room,
  reason,
  detail,
  notes,
  takes,
  save,
  external,
}: {
  room: TechnicianRoom;
  reason: LumeDisconnectReason;
  detail: SessionDetailResponse | undefined;
  notes: NotesState;
  takes: readonly Take[];
  save: SaveNotes;
  /** Opened from another program: there is no panel to go back to. */
  external: boolean;
}): JSX.Element {
  const over = reason === 'ended' || reason === 'expired';
  const transfers = room.files
    .getState()
    .transfers.filter(({ direction, state }) => direction === 'in' && state === 'done');
  return (
    <div className="min-h-dvh bg-background">
      <header className="masthead">
        <div className="frame masthead-inner">
          <Wordmark />
        </div>
      </header>
      <main className="frame grid gap-10 py-8 md:grid-cols-[minmax(0,1fr)_20rem] md:py-12">
        <section>
          <h1 className="page-title">{over ? t('Sesión terminada') : t('Ya no estás en la sesión')}</h1>
          <p className="mt-3 text-ink-secondary" role="status">
            {endings[reason]()}
          </p>
          {over ? (
            <Outcome detail={detail} notes={notes} save={save} external={external} />
          ) : (
            <div className="mt-6 flex flex-wrap gap-2">
              <button
                type="button"
                className="action-primary"
                onClick={() => window.location.reload()}
              >
                {t('Volver a entrar aquí')}
              </button>
              {!external && (
                <Link to="/dashboard" className="action-secondary">
                  {t('Ir a las sesiones')}
                </Link>
              )}
            </div>
          )}
        </section>
        {(transfers.length > 0 || takes.length > 0) && (
          <aside>
            <h2 className="section-title">{t('Archivos de la sesión')}</h2>
            <p className="mb-4 mt-2 text-sm text-ink-secondary">
              {t('Se borran de este navegador al salir. Guarda lo que necesites.')}
            </p>
            {transfers.length > 0 && (
              <FileList
                files={room.files}
                keepLabel={t('Guardar')}
                onKeep={(transfer) => room.received.save(transfer)}
              />
            )}
            {takes.length > 0 && <TakesList takes={takes} />}
          </aside>
        )}
      </main>
    </div>
  );
}

function Outcome({
  detail,
  notes,
  save,
  external,
}: {
  detail: SessionDetailResponse | undefined;
  notes: NotesState;
  save: SaveNotes;
  external: boolean;
}) {
  const id = useId();
  const [outcome, setOutcome] = useState<SessionOutcome | null>(detail?.session.outcome ?? null);
  const [summary, setSummary] = useState(detail?.session.summary ?? '');
  const [status, setStatus] = useState<'open' | 'saving' | 'saved' | 'failed'>('open');
  const [writer, setWriter] = useState<SummaryWriter>('phrases');
  const [draft, setDraft] = useState<{ busy: boolean; note: string }>({ busy: false, note: '' });
  const job = useRef<AbortController | null>(null);

  useEffect(() => {
    void summaryWriter().then(setWriter);
    return () => job.current?.abort();
  }, []);

  const write = async () => {
    const run = new AbortController();
    job.current = run;
    setDraft({ busy: true, note: t('Preparando el resumen…') });
    try {
      const text = await draftSummary(notes.text, writer, {
        signal: run.signal,
        onProgress: (percent) =>
          setDraft({ busy: true, note: t('Descargando el modelo: {percent} %', { percent }) }),
      });
      setSummary(text.slice(0, summaryLimit));
      setDraft({ busy: false, note: t('Revísalo antes de guardarlo.') });
    } catch {
      setDraft({
        busy: false,
        note: run.signal.aborted ? '' : t('No se ha podido redactar. Escríbelo a mano.'),
      });
    }
  };

  const submit = async () => {
    setStatus('saving');
    try {
      await notes.flush();
      await save({ outcome, summary: summary.trim() || null });
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  };

  return (
    <form
      className="mt-8 grid max-w-xl gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset className="choice">
        <legend className="mb-2 font-semibold">{t('¿Cómo ha quedado?')}</legend>
        {(Object.keys(outcomes) as SessionOutcome[]).map((value) => (
          <label key={value}>
            <input
              type="radio"
              name={`${id}-outcome`}
              checked={outcome === value}
              onChange={() => {
                setOutcome(value);
                setStatus('open');
              }}
            />
            {outcomes[value]()}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-2">
        <label htmlFor={`${id}-summary`} className="font-semibold">
          {t('Resumen para el historial')}
        </label>
        <textarea
          id={`${id}-summary`}
          className="field min-h-28"
          maxLength={summaryLimit}
          value={summary}
          onChange={(event) => {
            setSummary(event.target.value);
            setStatus('open');
          }}
        />
        {notes.text.trim() && (
          <div className="flex flex-wrap items-center gap-3">
            {draft.busy ? (
              <button
                type="button"
                className="action-secondary"
                onClick={() => job.current?.abort()}
              >
                {t('Cancelar')}
              </button>
            ) : (
              <button type="button" className="action-secondary" onClick={() => void write()}>
                {writer === 'phrases'
                  ? t('Sacar las frases clave de mis notas')
                  : t('Redactar con mis notas')}
              </button>
            )}
            <p role="status" className="text-sm text-ink-secondary">
              {draft.note}
            </p>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="action-primary" disabled={status === 'saving'}>
          {status === 'saving' ? t('Guardando…') : t('Guardar')}
        </button>
        {!external && (
          <>
            <Link to="/dashboard" className="action-secondary">
              {t('Ir a las sesiones')}
            </Link>
            <Link to="/session/new" className="action-secondary">
              {t('Nueva sesión')}
            </Link>
          </>
        )}
        <p role="status" className="w-full text-sm">
          {status === 'saved' && t('Guardado en el historial.')}
          {status === 'failed' && (
            <span className="text-danger">
              {t('No se ha podido guardar. Vuelve a intentarlo.')}
            </span>
          )}
        </p>
      </div>
    </form>
  );
}
