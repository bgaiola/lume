import { t, Wordmark } from '@lume/ui';
import { Link } from '@tanstack/react-router';

/** An address that leads nowhere: mistyped, or from an older version. */
export function MissingPage(): JSX.Element {
  return (
    <main className="frame flex min-h-dvh flex-col items-start justify-center gap-4">
      <Wordmark />
      <h1 className="section-title">{t('Esta página no existe')}</h1>
      <Link to="/dashboard" className="action-primary">
        {t('Ir a las sesiones')}
      </Link>
    </main>
  );
}
