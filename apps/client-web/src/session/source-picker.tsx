import { t } from '@lume/ui';
import { AppWindow, Monitor, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { shareDisplays, shareWindows, type NativeSource } from '@/lib/desktop-share';

export interface Choice {
  source: NativeSource;
  /** Ready to be read afterwards, while it is being shown. */
  title: string;
}
interface Option extends Choice {
  name: string;
  detail: string;
}
const keyOf = ({ source }: Choice) => `${source.kind}:${source.id}`;

/** In the application: which monitor or window to show. */
export function SourcePicker({
  value,
  onChange,
}: {
  value: Choice | null;
  onChange: (choice: Choice | null) => void;
}): JSX.Element {
  const [options, setOptions] = useState<readonly Option[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  const load = useCallback(async () => {
    setState('loading');
    const [screens, programs] = await Promise.allSettled([shareDisplays(), shareWindows()]);
    const displays = screens.status === 'fulfilled' ? screens.value : [];
    const windows = programs.status === 'fulfilled' ? programs.value : [];
    const found: Option[] = [
      ...displays.map(({ id, title }) => ({
        source: { kind: 'display' as const, id },
        title,
        name: title,
        detail: t('Todo lo que aparezca en este monitor'),
      })),
      ...windows.map(({ id, title, app }) => ({
        source: { kind: 'window' as const, id },
        title: t('La ventana «{title}»', { title: title || app }),
        name: title || app,
        detail: app,
      })),
    ];
    setOptions(found);
    setState(screens.status === 'rejected' && programs.status === 'rejected' ? 'failed' : 'ready');
    const main = displays.find(({ primary }) => primary) ?? displays[0];
    onChange(found.find(({ source }) => source.id === main?.id) ?? null);
  }, [onChange]);
  useEffect(() => void load(), [load]);

  return (
    <fieldset className="sources">
      <legend className="font-semibold">{t('¿Qué quieres enseñar?')}</legend>
      <div className="sources-list">
        {options.map((option) => (
          <label key={keyOf(option)}>
            <input
              type="radio"
              name="share-source"
              checked={value !== null && keyOf(value) === keyOf(option)}
              onChange={() => onChange(option)}
            />
            {option.source.kind === 'display' ? (
              <Monitor size={18} aria-hidden />
            ) : (
              <AppWindow size={18} aria-hidden />
            )}
            <span className="min-w-0">
              <span className="block truncate">{option.name}</span>
              <small className="block truncate text-ink-secondary">{option.detail}</small>
            </span>
          </label>
        ))}
        {state === 'loading' && <p role="status">{t('Buscando monitores y ventanas…')}</p>}
      </div>
      {state === 'failed' && (
        <p role="alert" className="text-danger">
          {t(
            'No se han podido ver las pantallas de este equipo. En un Mac, activa Lume en Ajustes del Sistema > Privacidad y seguridad > Grabación de pantalla y del audio del sistema. En Linux hace falta una sesión X11.',
          )}
        </p>
      )}
      <button type="button" className="text-link min-h-11 text-sm" onClick={() => void load()}>
        <RotateCw size={15} aria-hidden />
        {t('Actualizar la lista')}
      </button>
    </fieldset>
  );
}
