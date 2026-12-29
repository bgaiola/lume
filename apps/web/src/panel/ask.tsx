import { t } from '@lume/ui';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';

import { problemWords } from './words';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

/** A button for what cannot be undone. It says what will happen, and does it on a second press. */
export function Ask({
  label,
  className = 'action-secondary',
  title,
  children,
  confirm,
  run,
}: {
  label: ReactNode;
  className?: string;
  title: string;
  children: ReactNode;
  confirm: string;
  run: () => Promise<unknown>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const action = useMutation({ mutationFn: run, onSuccess: () => setOpen(false) });
  const busy = action.isPending;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          action.reset();
          setOpen(next);
        }
      }}
    >
      <DialogTrigger className={className}>{label}</DialogTrigger>
      <DialogContent busy={busy}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="grid gap-2 text-ink-secondary">{children}</div>
        </DialogDescription>
        {action.error && (
          <p role="alert" className="text-danger">
            {problemWords(action.error)}
          </p>
        )}
        <DialogFooter>
          <button
            type="button"
            className="action-secondary"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            {t('Cancelar')}
          </button>
          <button
            type="button"
            className="action-stop"
            disabled={busy}
            onClick={() => action.mutate()}
          >
            {busy ? t('Un momento…') : confirm}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
