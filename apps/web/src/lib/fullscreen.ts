import { useSyncExternalStore } from 'react';

const follow = (changed: () => void) => {
  document.addEventListener('fullscreenchange', changed);
  return () => document.removeEventListener('fullscreenchange', changed);
};

/** What takes the whole screen, while something does. The rest of the page cannot be seen. */
export const useFullscreenElement = (): Element | null =>
  useSyncExternalStore(follow, () => document.fullscreenElement);
