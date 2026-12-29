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
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        action.reset();
        setOpen(next);
      }}
    >
      <DialogTrigger className={className}>{label}</DialogTrigger>
      <DialogContent>
        <DialogTitle className="pr-8">{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="grid gap-2 text-base text-ink-secondary">{children}</div>
        </DialogDescription>
        {action.error && (
          <p role="alert" className="text-danger">
            {problemWords(action.error)}
          </p>
        )}
        <DialogFooter>
          <button type="button" className="action-secondary" onClick={() => setOpen(false)}>
            {t('Cancelar')}
          </button>
          <button
            type="button"
            className="action-stop"
            disabled={action.isPending}
            onClick={() => action.mutate()}
          >
            {action.isPending ? t('Un momento…') : confirm}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
