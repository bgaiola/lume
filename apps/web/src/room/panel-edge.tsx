import { t } from '@lume/ui';
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

import { limitsIn, within } from './side-panel';

const step = 1;

const rem = (): number => parseFloat(getComputedStyle(document.documentElement).fontSize);

/** Between the picture and what is beside it. Whoever attends moves it to where it suits them. */
export function PanelEdge({
  width,
  onResize,
}: {
  width: number;
  /** In rem. Without one, the usual one. */
  onResize: (width: number | null) => void;
}): JSX.Element {
  const pulled = useRef<{ from: number; width: number } | null>(null);
  const limits = limitsIn(window.innerWidth / rem());
  const now = within(width, limits);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button === 0) {
      event.currentTarget.setPointerCapture(event.pointerId);
      pulled.current = { from: event.clientX, width: now };
    }
  };
  const onPointerMove = ({ clientX }: PointerEvent) => {
    if (pulled.current) {
      const { from, width: before } = pulled.current;
      onResize(within(before + (from - clientX) / rem(), limits));
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = {
      ArrowLeft: now + step,
      ArrowRight: now - step,
      Home: limits.least,
      End: limits.most,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      onResize(within(next, limits));
    }
  };

  return (
    <div
      className="room-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Ancho de la barra lateral')}
      aria-controls="room-panel"
      aria-valuemin={Math.round(limits.least)}
      aria-valuemax={Math.round(limits.most)}
      aria-valuenow={Math.round(now)}
      title={t('Arrastra para cambiar el ancho. Con doble clic vuelve al normal.')}
      tabIndex={0}
      // Otherwise it would take the keyboard away from the other computer.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={() => (pulled.current = null)}
      onDoubleClick={() => onResize(null)}
      onKeyDown={onKeyDown}
    />
  );
}
