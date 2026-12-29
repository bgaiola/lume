import { Wordmark } from '@lume/ui';
import { type ReactNode } from 'react';

/** The bar with the name on top, and whatever goes on its right. */
export function Page({ aside, children }: { aside?: ReactNode; children: ReactNode }): JSX.Element {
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
