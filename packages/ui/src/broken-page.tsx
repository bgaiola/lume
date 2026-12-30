import { Component, type ReactNode } from 'react';

import { Wordmark } from './lume-mark';
import { t } from './text';

/** What is left when something breaks while a page is drawn: the truth, and how to go on. */
export function BrokenPage(): JSX.Element {
  return (
    <main className="frame flex min-h-dvh flex-col items-start justify-center gap-4">
      <Wordmark />
      <h1 className="section-title">{t('Esta página ha fallado')}</h1>
      <p role="alert" className="max-w-lg text-ink-secondary">
        {t('Si compartías algo, ya no se ve. Vuelve a cargar la página para seguir.')}
      </p>
      <button type="button" className="action-primary" onClick={() => window.location.reload()}>
        {t('Volver a cargar')}
      </button>
    </main>
  );
}

/**
 * Without it, a mistake in one corner leaves a white page. Whatever was alive
 * inside is taken down first, so nothing goes on being shared behind this.
 */
export class Safe extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError(): { broken: boolean } {
    return { broken: true };
  }

  override render(): ReactNode {
    return this.state.broken ? <BrokenPage /> : this.props.children;
  }
}

/**
 * A page opened before a new version was published asks for pieces that are
 * gone. Loading it again brings the new ones. Only once: when they are missing
 * for another reason, the page says so instead of loading forever.
 */
export function reloadWhenOutdated(): void {
  let reloading = false;
  window.addEventListener('vite:preloadError', (event) => {
    const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (visit?.type === 'reload' && performance.now() < 60_000) {
      return;
    }
    event.preventDefault();
    // Several pieces can be missing at the same time.
    if (!reloading) {
      reloading = true;
      window.location.reload();
    }
  });
}
