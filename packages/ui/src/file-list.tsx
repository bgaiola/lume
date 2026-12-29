import { type FileFailure } from '@lume/protocol';
import { type FileExchange, type Transfer } from '@lume/webrtc';
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';

import { formatBytes, t } from './text';
import { useObservable } from './use-observable';

const failures: Record<FileFailure, () => string> = {
  size: () => t('Supera el límite de 1 GB.'),
  storage: () => t('No hay espacio, o no se ha podido guardar.'),
  read: () => t('El archivo ha cambiado o ya no está.'),
  lost: () => t('Se ha cortado a medias.'),
};

function describe({ state, direction, moved, size, failure }: Transfer): string {
  switch (state) {
    case 'queued':
      return t('En cola');
    case 'asking':
      return direction === 'out' ? t('Esperando a que lo acepte') : t('Quiere enviártelo');
    case 'moving':
      return t('{moved} de {size}', { moved: formatBytes(moved), size: formatBytes(size) });
    case 'done':
      return direction === 'out' ? t('Entregado') : t('Recibido');
    case 'declined':
      return direction === 'out' ? t('No lo ha aceptado') : t('Rechazado');
    case 'cancelled':
      return t('Cancelado');
    case 'failed':
      return failure === 'lost' && moved === 0
        ? t('No ha llegado a salir.')
        : failures[failure ?? 'lost']();
  }
}

export function FileList({
  files,
  keepLabel,
  onKeep,
}: {
  files: FileExchange;
  /** What the button of a received file says and does. */
  keepLabel: string;
  onKeep: (transfer: Transfer) => void;
}): JSX.Element {
  const { transfers } = useObservable(files);
  return (
    <ul className="file-list" aria-label={t('Archivos de la sesión')}>
      {[...transfers].reverse().map((transfer) => {
        const { id, direction, state, failure, name, size, moved, risky } = transfer;
        const incoming = direction === 'in';
        const Icon = incoming ? ArrowDownToLine : ArrowUpFromLine;
        const retriable =
          !incoming && failure !== 'size' && (state === 'failed' || state === 'declined');
        return (
          <li key={id} data-state={state}>
            <Icon size={17} aria-hidden />
            <div className="min-w-0">
              <p className="break-words font-medium">
                <span className="sr-only">{incoming ? t('Recibido: ') : t('Enviado: ')}</span>
                {name}
              </p>
              <p className="text-sm text-ink-secondary">
                {state !== 'moving' && `${formatBytes(size)} · `}
                {describe(transfer)}
              </p>
              {state === 'moving' && (
                <progress max={Math.max(size, 1)} value={moved} aria-label={name} />
              )}
              {incoming && risky && (state === 'asking' || state === 'done') && (
                <p className="text-sm font-medium text-warm">
                  {t('Este tipo de archivo puede instalar o ejecutar programas.')}
                </p>
              )}
              <div className="flex flex-wrap gap-2 empty:hidden">
                {incoming && state === 'asking' && (
                  <>
                    <button
                      type="button"
                      className="action-secondary"
                      onClick={() => files.decline(id)}
                    >
                      {t('Rechazar')}
                    </button>
                    <button
                      type="button"
                      className="action-primary"
                      onClick={() => void files.accept(id)}
                    >
                      {t('Recibir')}
                    </button>
                  </>
                )}
                {incoming && state === 'done' && (
                  <button
                    type="button"
                    className="action-secondary"
                    onClick={() => onKeep(transfer)}
                  >
                    {keepLabel}
                  </button>
                )}
                {(state === 'moving' ||
                  state === 'queued' ||
                  (!incoming && state === 'asking')) && (
                  <button
                    type="button"
                    className="action-secondary"
                    onClick={() => files.cancel(id)}
                  >
                    {t('Cancelar')}
                  </button>
                )}
                {retriable && (
                  <button
                    type="button"
                    className="action-secondary"
                    onClick={() => files.retry(id)}
                  >
                    {t('Volver a enviar')}
                  </button>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
