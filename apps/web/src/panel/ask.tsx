import { t } from '@lume/ui';
import { useMutation } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';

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
  asks,
  run,
}: {
  label: ReactNode;
  className?: string;
  title: string;
  children: ReactNode;
  confirm: string;
  /** Something they have to write as well. */
  asks?: { label: string; isRight: (written: string) => boolean };
  run: (written: string) => Promise<unknown>;
}): JSX.Element {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [written, setWritten] = useState('');
  const action = useMutation({ mutationFn: run, onSuccess: () => setOpen(false) });
  const busy = action.isPending;
  const ready = !busy && (!asks || asks.isRight(written));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          action.reset();
          setWritten('');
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
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) {
              action.mutate(written);
            }
          }}
        >
          {asks && (
            <label className="grid gap-2 font-semibold">
              {asks.label}
              <input
                className="field session-code font-normal"
                autoFocus
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={20}
                aria-invalid={action.isError}
                aria-describedby={action.isError ? id : undefined}
                value={written}
                onChange={(event) => {
                  setWritten(event.target.value);
                  action.reset();
                }}
              />
            </label>
          )}
          {action.error && (
            <p id={id} role="alert" className="text-danger">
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
            <button type="submit" className="action-stop" disabled={!ready}>
              {busy ? t('Un momento…') : confirm}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
