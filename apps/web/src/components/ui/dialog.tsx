import { t } from '@lume/ui';
import * as Primitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { type ReactNode } from 'react';

import { useFullscreenElement } from '@/lib/fullscreen';

/** What stops everything until somebody answers. The library keeps the focus inside. */
export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;
export const DialogDescription = Primitive.Description;

export function DialogContent({
  busy = false,
  children,
}: {
  /** What they answered is being done. It cannot be taken back by closing this. */
  busy?: boolean;
  children: ReactNode;
}): JSX.Element {
  const fullscreen = useFullscreenElement();
  return (
    <Primitive.Portal container={fullscreen}>
      <Primitive.Overlay className="fixed inset-0 z-50 bg-black/60" />
      <Primitive.Content className="fixed left-1/2 top-1/2 z-50 grid max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto border border-border bg-card p-6 text-card-foreground">
        {children}
        <Primitive.Close
          className="absolute right-1 top-1 grid h-11 w-11 place-items-center"
          aria-label={t('Cerrar')}
          disabled={busy}
        >
          <X size={18} aria-hidden />
        </Primitive.Close>
      </Primitive.Content>
    </Primitive.Portal>
  );
}

export function DialogTitle({ children }: { children: ReactNode }): JSX.Element {
  return <Primitive.Title className="section-title pr-8">{children}</Primitive.Title>;
}

export function DialogFooter({ children }: { children: ReactNode }): JSX.Element {
  return <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{children}</div>;
}
