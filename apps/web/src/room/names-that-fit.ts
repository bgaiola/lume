import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Leaves the names of the tools that fit in a row, and only the picture of the
 * others. How much they take depends on the language and on what is going on, so
 * they are measured. Those that matter least go first: see `NameKept`.
 */
export function useNamesThatFit(): RefObject<HTMLDivElement> {
  const row = useRef<HTMLDivElement>(null);
  const fit = useCallback(() => {
    const box = row.current;
    if (!box) {
      return;
    }
    const tools = [...box.querySelectorAll<HTMLElement>('.tool')].reverse();
    for (const tool of tools) {
      delete tool.dataset.bare;
    }
    for (const kept of ['last', 'middle']) {
      for (const tool of tools) {
        if (box.scrollWidth <= box.clientWidth) {
          return;
        }
        if (tool.dataset.kept === kept) {
          tool.dataset.bare = '';
        }
      }
    }
  }, []);
  // After anything that changes in the row, and before it is seen.
  useLayoutEffect(fit);
  useEffect(() => {
    const watch = new ResizeObserver(fit);
    if (row.current) {
      watch.observe(row.current);
    }
    // Measured with other letters until its own arrive.
    void document.fonts.ready.then(fit);
    return () => watch.disconnect();
  }, [fit]);
  return row;
}
