import { useSyncExternalStore } from 'react';

/** Follow the state of one of the SDK's classes. */
export function useObservable<State>(source: {
  getState: () => State;
  subscribe: (watcher: () => void) => () => void;
}): State {
  return useSyncExternalStore(source.subscribe, source.getState);
}
