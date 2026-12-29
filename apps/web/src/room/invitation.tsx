import { t } from '@lume/ui';
import { Copy, Mail, Share2 } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';

/** What the technician gives the customer so that they can come in. */
export function Invitation({
  code,
  joinUrl,
  sender,
}: {
  code: string;
  joinUrl: string;
  /** Technician or company, as the customer knows them. */
  sender: string;
}): JSX.Element {
  const [notice, setNotice] = useState('');
  const address = new URL(joinUrl);
  const message = t(
    'Hola. Soy {sender}. Para que pueda ayudarte, abre este enlace: {url}. Si te lo pide, el código es {code}.',
    { sender, url: joinUrl, code },
  );
  const copy = async (value: string, done: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(done);
    } catch {
      setNotice(t('No se ha podido copiar. Selecciónalo y cópialo a mano.'));
    }
  };

  return (
    <section className="invitation" aria-labelledby="invitation-title">
      <div>
        <h2 id="invitation-title" className="section-title">
          {t('Esperando al cliente')}
        </h2>
        <p className="mt-2 text-ink-secondary">
          {t('Pídele que entre en {site} y escriba este código:', { site: address.host })}
        </p>
        <p className="invitation-code" aria-label={[...code].join(' ')}>
          {code}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="action-primary"
            onClick={() => void copy(joinUrl, t('Enlace copiado.'))}
          >
            <Copy size={17} aria-hidden />
            {t('Copiar enlace')}
          </button>
          <button
            type="button"
            className="action-secondary"
            onClick={() => void copy(code, t('Código copiado.'))}
          >
            {t('Copiar código')}
          </button>
          <a
            className="action-secondary"
            href={`https://wa.me/?text=${encodeURIComponent(message)}`}
            target="_blank"
            rel="noreferrer noopener"
          >
            WhatsApp
          </a>
          <a
            className="action-secondary"
            href={`mailto:?subject=${encodeURIComponent(t('Sesión de asistencia'))}&body=${encodeURIComponent(message)}`}
          >
            <Mail size={17} aria-hidden />
            {t('Correo')}
          </a>
          {'share' in navigator && (
            <button
              type="button"
              className="action-secondary"
              onClick={() => void navigator.share({ text: message }).catch(() => undefined)}
            >
              <Share2 size={17} aria-hidden />
              {t('Compartir')}
            </button>
          )}
        </div>
        <p role="status" className="mt-3 min-h-6 text-sm">
          {notice}
        </p>
      </div>
      <figure className="invitation-qr">
        <QRCodeSVG
          value={joinUrl}
          size={168}
          marginSize={2}
          role="img"
          aria-label={t('Código QR para entrar en la sesión')}
        />
        <figcaption className="mt-2 text-sm text-ink-secondary">
          {t('Con la cámara del móvil')}
        </figcaption>
      </figure>
    </section>
  );
}
