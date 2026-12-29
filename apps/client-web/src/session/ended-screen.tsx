import { type SessionInfoResponse } from '@lume/protocol';
import { rich, t } from '@lume/ui';
import { type LumeDisconnectReason } from '@lume/webrtc';
import { LogIn } from 'lucide-react';

import { Page } from './page';
import { Rating } from './rating';
import { downloadFor } from './welcome-screen';
import { endings } from './words';

import { homePath } from '@/lib/env';

export function EndedScreen({
  reason,
  moved,
  info,
  feedbackToken,
  met,
  returning,
  error,
  onReturn,
}: {
  reason: LumeDisconnectReason;
  /** They left to go on with the application. */
  moved: boolean;
  info: SessionInfoResponse;
  feedbackToken: string;
  /** They got to work together, so there is something to have an opinion about. */
  met: boolean;
  returning: boolean;
  error: string | null;
  onReturn: () => void;
}): JSX.Element {
  const { title, detail, comeBack, ...ending } = endings[reason];
  const rate = ending.rate && met && !moved;
  return (
    <Page>
      <main className="frame narrow">
        <div role="status">
          <h1 className="section-title">{moved ? t('Sigue en la aplicación') : title()}</h1>
        </div>
        <p className="mt-3 text-ink-secondary">
          {moved
            ? rich(
                'Si no se ha abierto, {download} y escribe allí el código {code}. También puedes seguir aquí.',
                {
                  download: (
                    <a className="underline" href={downloadFor()} target="_blank" rel="noreferrer">
                      {t('descárgala')}
                    </a>
                  ),
                  code: <strong className="font-mono">{info.code}</strong>,
                },
              )
            : detail()}
        </p>
        {rate && (
          <Rating code={info.code} feedbackToken={feedbackToken} technician={info.hostName} />
        )}
        <div className="mt-6 flex flex-wrap gap-2">
          {comeBack && (
            <button
              type="button"
              className={rate ? 'action-secondary' : 'action-primary'}
              disabled={returning}
              onClick={onReturn}
            >
              <LogIn size={17} aria-hidden />
              {returning ? t('Entrando…') : moved ? t('Seguir aquí') : t('Volver a entrar')}
            </button>
          )}
          <a className="action-secondary" href={homePath}>
            {t('Ir al inicio')}
          </a>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-danger">
            {error}
          </p>
        )}
      </main>
    </Page>
  );
}
