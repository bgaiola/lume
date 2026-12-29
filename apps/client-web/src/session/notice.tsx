import { t } from '@lume/ui';
import { RotateCcw } from 'lucide-react';
import { type ReactNode } from 'react';

import { Page } from './page';

import { homePath } from '@/lib/env';

/** A whole page that says one thing. */
export function Notice({
  title,
  text,
  onRetry,
  another = false,
  children,
}: {
  title: string;
  text?: string;
  onRetry?: () => void;
  /** Offer to write another code. */
  another?: boolean;
  children?: ReactNode;
}): JSX.Element {
  return (
    <Page>
      <main className="frame narrow">
        <div role="status">
          <h1 className="section-title">{title}</h1>
        </div>
        {text && <p className="mt-3 text-ink-secondary">{text}</p>}
        {children}
        {(onRetry ?? another) && (
          <div className="mt-6 flex flex-wrap gap-2">
            {onRetry && (
              <button type="button" className="action-primary" onClick={onRetry}>
                <RotateCcw size={17} aria-hidden />
                {t('Volver a intentarlo')}
              </button>
            )}
            {another && (
              <a className="action-secondary" href={homePath}>
                {t('Escribir otro código')}
              </a>
            )}
          </div>
        )}
      </main>
    </Page>
  );
}
