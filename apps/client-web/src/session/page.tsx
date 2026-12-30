import { Wordmark } from '@lume/ui';
import { useLayoutEffect, type ReactNode } from 'react';

/** The bar with the name on top, and whatever goes on its right. */
export function Page({ aside, children }: { aside?: ReactNode; children: ReactNode }): JSX.Element {
  // Another screen starts at its beginning, not where the previous one was left.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, []);
  return (
    <div className="page">
      <header className="masthead">
        <div className="frame masthead-inner">
          <Wordmark />
          {aside}
        </div>
      </header>
      {children}
    </div>
  );
}
