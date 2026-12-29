import { FileList, formatBytes, saveFile, t, useObservable } from '@lume/ui';
import { Paperclip } from 'lucide-react';
import { useRef, useState } from 'react';

import { type TechnicianRoom } from './technician-room';

/** A capture or a recording made in this session. */
export interface Take {
  id: string;
  name: string;
  file: Blob;
}

export function TakesList({ takes }: { takes: readonly Take[] }): JSX.Element {
  return (
    <ul className="file-list" aria-label={t('Capturas y grabaciones')}>
      {[...takes].reverse().map(({ id, name, file }) => (
        <li key={id}>
          <div className="min-w-0">
            <p className="break-words font-medium">{name}</p>
            <p className="text-sm text-ink-secondary">{formatBytes(file.size)}</p>
            <button
              type="button"
              className="action-secondary"
              onClick={() => saveFile(file, name)}
            >
              {t('Guardar otra vez')}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function FilesPanel({
  room,
  peer,
  takes,
}: {
  room: TechnicianRoom;
  peer: string;
  takes: readonly Take[];
}): JSX.Element {
  const { transfers } = useObservable(room.files);
  const { customer } = useObservable(room.desk);
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const outdated = customer !== null && !customer.features.includes('files');
  return (
    <div
      className="files"
      data-over={over || undefined}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(!outdated);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (!outdated) {
          room.files.offer(event.dataTransfer.files);
        }
      }}
    >
      {outdated ? (
        <p>
          {t('La versión de Lume de {peer} no puede recibir archivos. Tiene que actualizarla.', {
            peer,
          })}
        </p>
      ) : (
        <>
          <button
            type="button"
            className="action-secondary w-full"
            onClick={() => picker.current?.click()}
          >
            <Paperclip size={17} aria-hidden />
            {t('Enviar un archivo')}
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={({ currentTarget }) => {
              room.files.offer(currentTarget.files ?? []);
              currentTarget.value = '';
            }}
          />
          <p className="text-sm text-ink-secondary">
            {t('También puedes arrastrarlo aquí. Hasta 1 GB. {peer} decide si lo recibe.', {
              peer,
            })}
          </p>
        </>
      )}
      {transfers.length > 0 && (
        <FileList
          files={room.files}
          keepLabel={t('Guardar')}
          onKeep={(transfer) => room.received.save(transfer)}
        />
      )}
      {takes.length > 0 && (
        <>
          <h3 className="mt-4 font-semibold">{t('Capturas y grabaciones')}</h3>
          <TakesList takes={takes} />
        </>
      )}
      {(transfers.length > 0 || takes.length > 0) && (
        <p className="text-sm text-ink-secondary">
          {t('Todo esto se borra de este navegador al cerrar la sesión. Guarda lo que necesites.')}
        </p>
      )}
    </div>
  );
}
