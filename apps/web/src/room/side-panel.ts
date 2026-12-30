import { useEffect, useRef, useState } from 'react';

export const panels = ['chat', 'files', 'notes', 'info'] as const;
export type Panel = (typeof panels)[number];

/** In rem, so that it grows with the size of the letters. */
const usual = 23.5;
const least = 18;
const most = 48;
/** What it can take of the window, which has to leave room for the picture. */
const share = 0.6;
const key = 'lume-room-panel';

interface Kept {
  /** `null` is the usual one, whatever it is by then. */
  width: number | null;
  hidden: boolean;
}

export function readKept(text: string | null): Kept {
  try {
    const { width, hidden } = JSON.parse(text ?? '{}') as Partial<Kept>;
    return {
      width: typeof width === 'number' && Number.isFinite(width) ? width : null,
      hidden: hidden === true,
    };
  } catch {
    return { width: null, hidden: false };
  }
}

/** The widths it can have in a window, all in rem. */
export function limitsIn(window: number): { least: number; most: number } {
  return { least, most: Math.max(least, Math.min(most, window * share)) };
}

export const within = (width: number, limits: { least: number; most: number }): number =>
  Math.min(limits.most, Math.max(limits.least, width));

function remembered(): Kept {
  try {
    return readKept(localStorage.getItem(key));
  } catch {
    // Storage may be forbidden. Then it lasts as long as this page.
    return readKept(null);
  }
}

export interface SidePanel {
  /** The one that can be seen, if any. */
  panel: Panel | null;
  open: (panel: Panel) => void;
  close: () => void;
  /** The one that was there before it was put away. */
  reopen: () => void;
  /** In rem. The window may have room for less: `fitted` is for the style. */
  width: number;
  fitted: string;
  resize: (width: number | null) => void;
}

/** What is beside the picture. The next session finds it as this one left it. */
export function useSidePanel(startsHidden: boolean): SidePanel {
  const [kept] = useState(remembered);
  const [panel, setPanel] = useState<Panel | null>(startsHidden || kept.hidden ? null : 'chat');
  const [width, resize] = useState(kept.width);
  const last = useRef<Panel>('chat');
  if (panel) {
    last.current = panel;
  }
  const hidden = panel === null;
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify({ width, hidden } satisfies Kept));
    } catch {
      // As above.
    }
  }, [width, hidden]);
  return {
    panel,
    open: setPanel,
    close: () => setPanel(null),
    reopen: () => setPanel(last.current),
    width: width ?? usual,
    fitted: `clamp(${least}rem, ${width ?? usual}rem, min(${most}rem, ${share * 100}vw))`,
    resize,
  };
}
