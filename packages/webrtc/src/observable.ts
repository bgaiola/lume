import { TypedEmitter } from './events';

/**
 * State that an interface can read and follow, plus things that happen once.
 *
 * `subscribe` and `getState` fit React's `useSyncExternalStore` as they are:
 * the same object is returned until something changes.
 */
export abstract class Observable<
  State extends object,
  Happenings extends Record<string, unknown> = Record<string, never>,
> extends TypedEmitter<Happenings> {
  private readonly watchers = new Set<() => void>();
  private current: State;

  protected constructor(initial: State) {
    super();
    this.current = initial;
  }

  readonly getState = (): State => this.current;

  readonly subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
    };
  };

  protected update(change: Partial<State>): void {
    this.current = { ...this.current, ...change };
    for (const watcher of [...this.watchers]) {
      watcher();
    }
  }
}
