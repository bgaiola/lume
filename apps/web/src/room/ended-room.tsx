import {
  type SessionDetailResponse,
  type SessionOutcome,
  type UpdateSessionRequest,
} from '@lume/protocol';
import { FileList, t, useObservable, Wordmark } from '@lume/ui';
import { type LumeDisconnectReason } from '@lume/webrtc';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';

import { TakesList } from './files-panel';
import { lossesIn } from './losses';
import { type NotesState } from './notes';
import { draftSummary, placeDraft, summaryWriter, type SummaryWriter } from './summary';
import { type TechnicianRoom } from './technician-room';
import { endings } from './words';

import { LeaveGuard } from '@/components/leave-guard';
import { OutcomeChoice } from '@/panel/outcome-choice';
import { useEdits } from '@/panel/use-edits';

const summaryLimit = 4_000;

/** The last thing the technician does with a session: say how it went. */
export function EndedRoom({
  room,
  reason,
  detail,
  notes,
  save,
  external,
  handedTo,
}: {
  room: TechnicianRoom;
  reason: LumeDisconnectReason;
  detail: SessionDetailResponse | undefined;
  notes: NotesState;
  save: (changes: UpdateSessionRequest) => Promise<unknown>;
  /** Opened from another program: there is no panel to go back to. */
  external: boolean;
  /** Who goes on with it, when this person has chosen them. */
  handedTo: string | null;
}): JSX.Element {
  const over = reason === 'ended' || reason === 'expired';
  const mine = reason !== 'handed-over';
  const { takes, since } = useObservable(room);
  const result = useResult(detail, notes, save);
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    // Once there is nothing left to save here. The guard below may still have something to ask.
    if (leaving) {
      setLeaving(false);
      void navigate({ to: '/dashboard' });
    }
  }, [leaving, navigate]);
  const session = detail?.session;
  /** The customer never came. There is nothing to say about how it went. */
  const unused = over && since === null && session?.startedAt === null;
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
          <h1 className="page-title">
            {over ? t('Sesión finalizada') : t('Ya no estás en la sesión')}
          </h1>
          <p className="mt-3 text-ink-secondary" role="status">
            {handedTo
              ? t('{name} sigue con la sesión.', { name: handedTo })
              : unused
                ? t('Nadie ha llegado a usar el código {code}, y ya no sirve.', {
                    code: session.code,
                  })
                : endings[reason]()}
          </p>
          {notes.status === 'failed' && (
            <p className="mt-3 text-danger" role="alert">
              {t('Las últimas notas aún no se han podido guardar.')}
            </p>
          )}
          {over && !unused ? (
            <Outcome
              result={result}
              notes={notes.text}
              external={external}
              onSaved={() => !external && setLeaving(true)}
            />
          ) : (
            <div className="mt-6 flex flex-wrap gap-2">
              {!over && mine && (
                <button
                  type="button"
                  className="action-primary"
                  onClick={() => window.location.reload()}
                >
                  {t('Volver a entrar aquí')}
                </button>
              )}
              {!external && (
                <>
                  <Link
                    to="/dashboard"
                    className={over || mine ? 'action-secondary' : 'action-primary'}
                  >
                    {t('Ir a las sesiones')}
                  </Link>
                  {over && (
                    <Link to="/session/new" className="action-secondary">
                      {t('Nueva sesión')}
                    </Link>
                  )}
                </>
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
      <LeaveGuard
        losses={() => [
          ...lossesIn(room, notes),
          ...(result.changed
            ? [{ text: t('El resultado y el resumen no están guardados.'), save: result.save }]
            : []),
        ]}
      />
    </div>
  );
}

interface Result {
  outcome: SessionOutcome | null;
  summary: string;
  changed: boolean;
  status: 'open' | 'saving' | 'saved' | 'failed';
  edit: (changes: { outcome?: SessionOutcome | null; summary?: string }) => void;
  save: () => Promise<boolean>;
}

/** How it went, in the words of whoever attended. It is theirs until they save it. */
function useResult(
  detail: SessionDetailResponse | undefined,
  notes: NotesState,
  save: (changes: UpdateSessionRequest) => Promise<unknown>,
): Result {
  const { values, changes, changed, edit, settle } = useEdits({
    outcome: detail?.session.outcome ?? null,
    summary: detail?.session.summary ?? '',
  });
  const [status, setStatus] = useState<Result['status']>('open');
  return {
    ...values,
    changed,
    status,
    edit: (more) => {
      edit(more);
      setStatus('open');
    },
    save: async () => {
      const { summary } = changes;
      setStatus('saving');
      try {
        await notes.flush();
        await save({
          ...changes,
          ...(summary === undefined ? {} : { summary: summary.trim() || null }),
        });
        settle(changes);
        setStatus('saved');
        return true;
      } catch {
        setStatus('failed');
        return false;
      }
    },
  };
}

function Outcome({
  result,
  notes,
  external,
  onSaved,
}: {
  result: Result;
  notes: string;
  external: boolean;
  onSaved: () => void;
}) {
  const id = useId();
  const { outcome, summary, status, edit } = result;
  const [writer, setWriter] = useState<SummaryWriter>('phrases');
  const [draft, setDraft] = useState<{ busy: boolean; note: string }>({ busy: false, note: '' });
  const job = useRef<AbortController | null>(null);
  /** The last draft put in the summary, to replace it with the next one. */
  const placed = useRef('');
  const written = useRef(summary);
  written.current = summary;

  useEffect(() => {
    void summaryWriter().then(setWriter);
    return () => job.current?.abort();
  }, []);

  const write = async () => {
    const run = new AbortController();
    job.current = run;
    setDraft({ busy: true, note: t('Preparando el resumen…') });
    try {
      const text = await draftSummary(notes, writer, run.signal);
      const next = placeDraft(written.current, {
        before: placed.current,
        draft: text,
        limit: summaryLimit,
      });
      placed.current = next.placed;
      edit({ summary: next.summary });
      setDraft({ busy: false, note: t('Revísalo antes de guardarlo.') });
    } catch {
      // Only when they stopped it.
      setDraft({ busy: false, note: '' });
    }
  };

  return (
    <form
      className="mt-8 grid max-w-xl gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void result.save().then((saved) => saved && onSaved());
      }}
    >
      <OutcomeChoice value={outcome} onChange={(next) => edit({ outcome: next })} />
      <div className="grid gap-2">
        <label htmlFor={`${id}-summary`} className="font-semibold">
          {t('Resumen para el historial')}
        </label>
        <textarea
          id={`${id}-summary`}
          className="field min-h-28"
          maxLength={summaryLimit}
          value={summary}
          onChange={(event) => edit({ summary: event.target.value })}
        />
        {notes.trim() && (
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
          {status === 'saving' ? t('Guardando…') : external ? t('Guardar') : t('Guardar y salir')}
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
          {status === 'saved' &&
            (external
              ? t('Guardado en el historial. Ya puedes cerrar esta pestaña.')
              : t('Guardado en el historial.'))}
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
