import { type LumeDisconnectReason } from '@lume/webrtc';
import { RotateCcw } from 'lucide-react';

import { isDesktop } from '../lib/desktop-share';

import { LumeMark } from './lume-mark';

type EndReason = LumeDisconnectReason | 'capture-failed';

interface EndScreenProps {
  reason: EndReason;
  message?: string;
  /** Restarts the flow. Absent when there is nothing sensible to retry. */
  onRetry?: () => void;
}

/**
 * Whether ending this way is worth offering a retry for.
 *
 * Stopping on purpose is not a failure, so offering "volver a intentarlo"
 * there would be noise. A dropped connection is, and every one of those used
 * to end in a phone call because the screen had no way forward.
 */
const RETRYABLE: ReadonlySet<EndReason> = new Set([
  'capture-failed',
  'media-revoked',
  'signaling-error',
  'ice-failed',
  'unknown',
]);

const REASON_COPY: Record<EndReason, { title: string; subtitle: string }> = {
  user: {
    title: 'Sesión finalizada.',
    subtitle: 'Has detenido la compartición.',
  },
  'host-left': {
    title: 'El técnico ha salido.',
    subtitle: 'La sesión ha terminado.',
  },
  'client-left': {
    title: 'Sesión finalizada.',
    subtitle: 'La compartición se ha detenido.',
  },
  'capture-failed': {
    title: 'Lume ha perdido la imagen compartida.',
    subtitle:
      'Comprueba que la pantalla o la ventana sigue disponible y que Lume tiene permiso para grabar la pantalla.',
  },
  'media-revoked': {
    title: 'Se ha detenido la pantalla compartida.',
    subtitle: 'Si quieres continuar, vuelve a elegir qué compartir.',
  },
  'signaling-error': {
    title: 'La sesión se ha interrumpido.',
    subtitle: 'Ha habido un problema con la conexión.',
  },
  'ice-failed': {
    title: 'No se ha podido establecer la conexión.',
    subtitle: 'Comprueba tu red y vuelve a intentarlo.',
  },
  unknown: {
    title: 'La sesión se ha interrumpido.',
    subtitle: 'Puedes volver a intentarlo.',
  },
};

export function EndScreen({ reason, message, onRetry }: EndScreenProps) {
  const copy = REASON_COPY[reason];
  const showRetry = Boolean(onRetry) && RETRYABLE.has(reason);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-10 px-6 py-12 text-center">
      <LumeMark size={48} />
      <div className="max-w-md space-y-2">
        <p className="font-semibold text-3xl">{copy.title}</p>
        <p className="text-sm text-muted-foreground">{message ?? copy.subtitle}</p>
      </div>
      {showRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center justify-center gap-2 bg-primary px-7 py-3 text-base font-semibold text-white transition-transform "
        >
          <RotateCcw className="h-4 w-4" aria-hidden />
          Volver a intentarlo
        </button>
      )}
      <a className="action-secondary" href={isDesktop ? window.location.pathname : '/'}>
        Volver al inicio
      </a>
    </div>
  );
}
