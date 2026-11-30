import { type SessionInfoResponse } from '@lume/protocol';
import { Lock, Monitor } from 'lucide-react';

import { LumeMark } from './lume-mark';

interface WelcomeScreenProps {
  picker?: React.ReactNode;
  disabled?: boolean;
  info: SessionInfoResponse;
  onStart: () => void;
  isStarting: boolean;
  errorMessage?: string;
}

export function WelcomeScreen({
  info,
  onStart,
  isStarting,
  errorMessage,
  picker,
  disabled,
}: WelcomeScreenProps) {
  const presenter = info.organizationName
    ? `${info.hostName} de ${info.organizationName}`
    : info.hostName;

  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <span className="wordmark">
            <LumeMark />
            Lume
          </span>
          <span className="text-sm">
            Sesión <strong className="font-mono">{info.code}</strong>
          </span>
        </div>
      </header>
      <main className="frame py-10 md:py-16">
        <div className="max-w-2xl">
          <h1 className="page-title">Compartir pantalla</h1>
          <p className="mt-4 break-words text-lg">
            Te atenderá <strong>{presenter}</strong>.
          </p>
          <div className="my-7 divide-y divide-line border-y border-line">
            <div className="flex items-start gap-4 py-5">
              <Monitor size={22} aria-hidden className="shrink-0" />
              <div className="min-w-0 flex-1">
                {picker ?? (
                  <p>Elige en tu navegador qué pantalla, ventana o pestaña quieres compartir.</p>
                )}
              </div>
            </div>
            <div className="flex items-start gap-4 py-5">
              <Lock size={22} aria-hidden className="shrink-0" />
              <p>
                El control, las capturas y la grabación requieren tu permiso. Puedes finalizar la
                sesión en cualquier momento.
              </p>
            </div>
          </div>
          <button className="action-primary" onClick={onStart} disabled={isStarting || disabled}>
            <Monitor size={17} aria-hidden />
            {isStarting ? 'Solicitando permiso...' : 'Compartir pantalla'}
          </button>
          {errorMessage && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {errorMessage}
            </p>
          )}
        </div>
      </main>
    </>
  );
}
