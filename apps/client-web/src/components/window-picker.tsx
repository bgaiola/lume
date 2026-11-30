import { useEffect, useState } from 'react';

import { shareWindows, type ShareWindow } from '../lib/desktop-share';

export function WindowPicker({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const [windows, setWindows] = useState<ShareWindow[]>([]);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    void shareWindows()
      .then((list) => {
        if (alive) {
          setWindows(list);
          setError(false);
        }
      })
      .catch(() => {
        if (alive) {
          setError(true);
        }
      });
    return () => {
      alive = false;
    };
  }, [revision]);
  return (
    <div className="space-y-2">
      <label htmlFor="share-window">Elige la ventana que verá el técnico</label>
      <select
        id="share-window"
        className="block w-full border border-border bg-background p-2"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
      >
        <option value="">Seleccionar ventana</option>
        {windows.map((w) => (
          <option key={w.id} value={w.id}>
            {w.title} ({w.app})
          </option>
        ))}
      </select>
      <button
        onClick={() => {
          onChange(null);
          setRevision((n) => n + 1);
        }}
        className="underline"
      >
        Actualizar lista
      </button>
      {error && (
        <p role="alert">
          No se pueden leer las ventanas. Revisa los permisos de pantalla. En Linux necesitas una
          sesión X11.
        </p>
      )}
    </div>
  );
}
