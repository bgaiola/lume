/** Half of what the panel weighs, and only whoever enters a session needs it. */
export const loadRoom = () => import('./room');

/** Ahead of time, for whoever is about to need it. If it fails, it is asked for again. */
export const expectRoom = (): void => void loadRoom().catch(() => undefined);
