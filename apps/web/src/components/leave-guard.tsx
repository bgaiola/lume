import { t } from '@lume/ui';
import { useBlocker } from '@tanstack/react-router';
import { useState } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';

/** Something that leaving the page would lose. */
export interface Loss {
  text: string;
  /** Keeps it instead. Answers whether it could. */
  save?: () => Promise<boolean>;
}

/**
 * Asks before somebody leaves with something half done, and says what it is.
 * When it is the browser that closes the page, it asks in its own words.
 */
export function LeaveGuard({
  losses,
  closing = () => false,
}: {
  losses: () => readonly Loss[];
  /** More reasons to ask before the page closes, such as a key pressed by mistake. */
  closing?: () => boolean;
}): JSX.Element {
  const blocker = useBlocker({
    shouldBlockFn: () => losses().length > 0,
    enableBeforeUnload: () => losses().length > 0 || closing(),
    withResolver: true,
  });
  /** The ones being saved, so that the question does not change meanwhile. */
  const [saving, setSaving] = useState<readonly Loss[] | null>(null);
  const [failed, setFailed] = useState(false);
  const asking = blocker.status === 'blocked';
  const shown = saving ?? (asking ? losses() : []);
  const saves = shown.flatMap(({ save }) => save ?? []);

  const stay = () => {
    setFailed(false);
    blocker.reset?.();
  };
  const saveAndLeave = async () => {
    setFailed(false);
    setSaving(shown);
    const saved = await Promise.all(saves.map((save) => save()));
    setSaving(null);
    if (saved.every(Boolean)) {
      blocker.proceed?.();
    } else {
      setFailed(true);
    }
  };

  return (
    <Dialog open={asking} onOpenChange={(open) => !open && !saving && stay()}>
      <DialogContent busy={saving !== null}>
        <DialogTitle>{t('Hay algo a medias')}</DialogTitle>
        <DialogDescription asChild>
          <ul className="grid gap-2">
            {shown.map(({ text }) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </DialogDescription>
        {failed && (
          <p role="alert" className="text-danger">
            {t('No se ha podido guardar. Vuelve a intentarlo.')}
          </p>
        )}
        <DialogFooter>
          <button
            type="button"
            className="action-secondary"
            disabled={saving !== null}
            onClick={stay}
          >
            {t('Quedarme')}
          </button>
          <button
            type="button"
            className="action-stop"
            disabled={saving !== null}
            onClick={() => blocker.proceed?.()}
          >
            {saves.length > 0 ? t('Salir sin guardar') : t('Salir igualmente')}
          </button>
          {saves.length > 0 && (
            <button
              type="button"
              className="action-primary"
              disabled={saving !== null}
              onClick={() => void saveAndLeave()}
            >
              {saving ? t('Guardando…') : t('Guardar y salir')}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
