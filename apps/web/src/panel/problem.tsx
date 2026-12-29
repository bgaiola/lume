import { t } from '@lume/ui';

import { problemWords } from './words';

/** What went wrong with a list or a page, and the way to try again. */
export function Problem({
  error,
  retry,
  busy,
}: {
  error: unknown;
  retry: () => unknown;
  busy?: boolean;
}): JSX.Element {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 py-4">
      <p>{problemWords(error)}</p>
      <button
        type="button"
        className="action-secondary"
        disabled={busy}
        onClick={() => void retry()}
      >
        {t('Reintentar')}
      </button>
    </div>
  );
}
