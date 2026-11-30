import { useEffect, useRef, useState } from 'react';

import { saveFile } from './local-media';
import { noteHighlights } from './note-highlights';

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
const options = {
  type: 'key-points',
  format: 'plain-text',
  length: 'short',
  expectedInputLanguages: ['es'],
  outputLanguage: 'es',
};
interface LocalModel {
  summarize(text: string, options: { signal: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface Summarizer {
  availability(settings: typeof options): Promise<Availability>;
  create(
    settings: typeof options & { signal: AbortSignal; monitor: (monitor: EventTarget) => void },
  ): Promise<LocalModel>;
}
const engine = (window as Window & { Summarizer?: Summarizer }).Summarizer;

export function SessionNotes({ code }: { code: string }) {
  const [notes, setNotes] = useState('');
  const [draft, setDraft] = useState('');
  const [available, setAvailable] = useState<Availability>('unavailable');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    let alive = true;
    void engine
      ?.availability(options)
      .then((v) => {
        if (alive) {
          setAvailable(v);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      job.current?.abort();
      job.current = null;
    };
  }, []);
  async function summarize() {
    if (job.current || !notes.trim()) {
      return;
    }
    if (!engine || available === 'unavailable') {
      setDraft(noteHighlights(notes));
      setMessage('Revisa las frases seleccionadas antes de guardarlas.');
      return;
    }
    const run = new AbortController();
    job.current = run;
    setBusy(true);
    setMessage('Preparando el resumen…');
    let model;
    try {
      model = await engine.create({
        ...options,
        signal: run.signal,
        monitor: (m) => {
          m.addEventListener('downloadprogress', (event) => {
            if (job.current !== run) {
              return;
            }
            const { loaded, total } = event as ProgressEvent;
            setMessage(
              total
                ? 'Descargando modelo: ' + Math.round((loaded / total) * 100) + ' %'
                : 'Descargando el modelo en este equipo…',
            );
          });
        },
      });
      const result = await model.summarize(notes.trim(), { signal: run.signal });
      if (job.current === run) {
        setDraft(result);
        setAvailable('available');
        setMessage('Revisa el resumen antes de guardarlo.');
      }
    } catch {
      if (job.current === run) {
        setMessage(
          run.signal.aborted
            ? 'Resumen cancelado.'
            : 'No se ha podido generar el resumen. Puedes guardar tus notas.',
        );
      }
    } finally {
      model?.destroy();
      if (job.current === run) {
        job.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <details className="border-y border-line py-2">
      <summary className="cursor-pointer py-2 font-medium">Notas y resumen con IA</summary>
      <div className="grid gap-2 py-3">
        <label htmlFor="session-notes">Notas del técnico</label>
        <textarea
          id="session-notes"
          value={notes}
          maxLength={12000}
          disabled={busy}
          onChange={(e) => {
            setNotes(e.target.value);
            setDraft('');
          }}
          className="min-h-20 border border-line bg-surface-base p-2"
        />
        <p className="text-xs text-ink-secondary">
          {available === 'unavailable'
            ? 'Este navegador puede seleccionar las frases clave de tus notas en este equipo.'
            : 'La IA resume estas notas en tu equipo.'}
        </p>
        <div className="flex flex-wrap gap-2">
          {!busy && (
            <button
              disabled={!notes.trim()}
              className="border border-line px-3 py-2"
              onClick={() => void summarize()}
            >
              {available === 'unavailable'
                ? 'Extraer frases clave'
                : available === 'available'
                  ? 'Resumir con IA'
                  : 'Descargar modelo y resumir'}
            </button>
          )}
          {busy && (
            <button className="border border-line px-3 py-2" onClick={() => job.current?.abort()}>
              Cancelar resumen
            </button>
          )}
          <button
            disabled={!notes.trim()}
            className="border border-line px-3 py-2"
            onClick={() =>
              saveFile(
                new Blob([notes], { type: 'text/plain;charset=utf-8' }),
                'Lume-' + code + '-notas.txt',
              )
            }
          >
            Guardar notas
          </button>
        </div>
        <p role="status">{message}</p>
        {draft && (
          <>
            <label htmlFor="summary-draft">Borrador del resumen</label>
            <textarea
              id="summary-draft"
              className="border border-line bg-surface-base p-2"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              className="justify-self-start border border-line px-3 py-2"
              onClick={() =>
                saveFile(
                  new Blob([draft], { type: 'text/plain;charset=utf-8' }),
                  'Lume-' + code + '-resumen.txt',
                )
              }
            >
              Guardar resumen
            </button>
          </>
        )}
      </div>
    </details>
  );
}
