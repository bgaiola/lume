import { type SessionInfoResponse } from '@lume/protocol';
import { type LumePeerState } from '@lume/webrtc';
import { X } from 'lucide-react';

import { LumeMark } from './lume-mark';

interface SharingScreenProps {
  children?: React.ReactNode;
  info: SessionInfoResponse;
  state: LumePeerState;
  onStop: () => void;
}

const STATE_COPY: Record<LumePeerState, string> = {
  idle: 'Conectando...',
  'signaling-connecting': 'Conectando con Lume...',
  'awaiting-peer': 'Esperando al técnico...',
  negotiating: 'Estableciendo conexión cifrada...',
  connected: 'está viendo tu pantalla',
  reconnecting: 'Reconectando...',
  closed: 'Sesión cerrada.',
};

export function SharingScreen({ info, state, onStop, children }: SharingScreenProps) {
  const presenter = info.organizationName
    ? `${info.hostName} de ${info.organizationName}`
    : info.hostName;
  const isConnected = state === 'connected';

  return (
    <>
      <header className="masthead sticky top-0 z-10">
        <div className="frame masthead-inner">
          <span className="wordmark">
            <LumeMark />
            Lume
          </span>
          <button type="button" onClick={onStop} className="action-stop">
            <X size={16} aria-hidden />
            Finalizar compartición
          </button>
        </div>
      </header>
      <main className="frame py-6 md:py-12">
        <div className="max-w-2xl">
          <p className="section-label">
            Sesión <span className="font-mono">{info.code}</span>
          </p>
          <h1 className="section-title my-3" role="status">
            {isConnected ? 'Pantalla compartida' : STATE_COPY[state]}
          </h1>
          {isConnected && (
            <p className="break-words text-ink-secondary">
              <strong>{presenter}</strong> {STATE_COPY[state]}.
            </p>
          )}
          {children}
        </div>
      </main>
    </>
  );
}
