import { useEffect, useState } from 'react';

import { shareDisplays, shareWindows, type ShareSource } from '../lib/desktop-share';

type Choice = ShareSource & { title: string };
const key = (s: ShareSource) => `${s.kind}:${s.id}`;

export function WindowPicker({
  value,
  onChange,
}: {
  value: ShareSource | null;
  onChange: (source: ShareSource | null) => void;
}) {
  const [choices, setChoices] = useState<Choice[]>([]);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    void Promise.allSettled([shareDisplays(), shareWindows()]).then(([displays, windows]) => {
      if (!alive) {return;}
      const list: Choice[] = [];
      if (displays.status === 'fulfilled') {
        for (const display of displays.value) {
          list.push({
            kind: 'display',
            id: display.id,
            title: `Pantalla completa · ${display.title}`,
          });
        }
      }
      if (windows.status === 'fulfilled') {
        for (const win of windows.value) {
          list.push({ kind: 'window', id: win.id, title: `${win.title} (${win.app})` });
        }
      }
      setChoices(list);
      setError(displays.status === 'rejected' || windows.status === 'rejected');
    });
    return () => {
      alive = false;
    };
  }, [revision]);
  return (
    <div className="space-y-2">
      <label htmlFor="share-window">Elige qué verá el técnico</label>
      <select
        id="share-window"
        className="block w-full border border-border bg-background p-2"
        value={value ? key(value) : ''}
        onChange={(e) => onChange(choices.find((s) => key(s) === e.target.value) ?? null)}
      >
        <option value="">Selecciona qué quieres compartir</option>
        {choices.map((choice) => (
          <option key={key(choice)} value={key(choice)}>
            {choice.title}
          </option>
        ))}
      </select>
      {value?.kind === 'display' && (
        <p>
          El técnico verá todo lo que aparezca en este monitor mientras cambias de aplicación.
          Para usar el ratón y el teclado tendrá que pedirte permiso.
        </p>
      )}
      <button
        onClick={() => {
          onChange(null);
          setChoices([]);
          setRevision((n) => n + 1);
        }}
        className="underline"
      >
        Actualizar lista
      </button>
      {error && (
        <p role="alert">
          No se han podido cargar todas las opciones. Revisa los permisos de pantalla. En Linux
          necesitas una sesión X11.
        </p>
      )}
    </div>
  );
}
