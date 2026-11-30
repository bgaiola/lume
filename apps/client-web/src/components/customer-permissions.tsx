import {
  readAssistance,
  type AssistanceKind,
  type AssistanceMessage,
  type CaptureFrameState,
} from '@lume/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { NativeShare } from '../lib/desktop-share';

type Request = { kind: AssistanceKind; id: string };
const question = {
  control: '¿Permites al técnico usar el ratón y el teclado en la ventana compartida?',
  capture: '¿Permites guardar una captura en el ordenador del técnico?',
  record: '¿Permites grabar la pantalla compartida y guardar el vídeo en el ordenador del técnico?',
};
const button = 'action-secondary';

export function CustomerPermissions({
  channel,
  native,
}: {
  channel: RTCDataChannel;
  native: NativeShare | null;
}) {
  const current = useRef<{
    pending?: Request;
    record?: string;
    control?: string;
    capture?: string;
  }>({});
  const [, render] = useState(0);
  const [notice, setNotice] = useState('');
  const [frameState, setFrameState] = useState<CaptureFrameState | null>(null);
  const refresh = () => render((n) => n + 1);
  const send = useCallback(
    (message: AssistanceMessage) => {
      if (channel.readyState === 'open') {
        channel.send(JSON.stringify(message));
      }
    },
    [channel],
  );
  const stop = useCallback(
    (kind: AssistanceKind) => {
      const id = current.current[kind];
      delete current.current[kind];
      if (kind === 'control') {
        void native?.revokeControl().catch(() => undefined);
      }
      if (id) {
        send({ type: 'stop', kind, id });
      }
      refresh();
    },
    [native, send],
  );

  useEffect(() => {
    let active = true;
    let processing = Promise.resolve();
    let queued = 0;
    const frame = (state: CaptureFrameState) => {
      setFrameState(state);
      send({ type: 'frame', state });
    };
    const ready = () => {
      send({ type: 'ready', control: native?.kind === 'window' });
      if (native) {
        frame(native.frameState);
      }
    };
    const unsubscribe = native?.onFrameState(frame);
    const reset = () => {
      current.current = {};
      void native?.revokeControl().catch(() => undefined);
      refresh();
    };
    const message = (e: MessageEvent) => {
      const m = readAssistance(e.data);
      if (!m) {
        return;
      }
      if (m.type === 'hello') {
        ready();
        return;
      }
      const grants = current.current;
      if (m.type === 'request') {
        if (
          grants.pending ||
          (m.kind === 'control' && native?.kind !== 'window') ||
          grants[m.kind]
        ) {
          send({ ...m, type: 'decision', allow: false });
          return;
        }
        if (grants.control) {
          stop('control');
        }
        grants.pending = { kind: m.kind, id: m.id };
        setNotice('');
        refresh();
      } else if (m.type === 'stop') {
        if (grants.pending?.id === m.id && grants.pending.kind === m.kind) {
          delete grants.pending;
        }
        if (grants[m.kind] === m.id) {
          stop(m.kind);
        }
        refresh();
      } else if (m.type === 'input' && grants.control === m.id && native) {
        if (queued >= 12) {
          return;
        }
        queued++;
        processing = processing
          .then(async () => {
            if (active && current.current.control === m.id) {
              await native.input(m.id, m.input);
            }
          })
          .catch(() => {
            if (active && current.current.control === m.id) {
              stop('control');
              setNotice('Control interrumpido. Puedes volver a autorizarlo.');
            }
          })
          .finally(() => {
            queued--;
          });
      }
    };
    channel.addEventListener('message', message);
    channel.addEventListener('open', ready);
    channel.addEventListener('close', reset);
    if (channel.readyState === 'open') {
      ready();
    }
    return () => {
      active = false;
      unsubscribe?.();
      for (const kind of ['control', 'record', 'capture'] as const) {
        const id = current.current[kind];
        if (id) {
          send({ type: 'stop', kind, id });
        }
      }
      reset();
      channel.removeEventListener('message', message);
      channel.removeEventListener('open', ready);
      channel.removeEventListener('close', reset);
    };
  }, [channel, native, send, stop]); // Each grant belongs to this connection.

  async function decide(allow: boolean) {
    const request = current.current.pending;
    if (!request) {
      return;
    }
    const owner = current.current;
    if (allow && request.kind === 'control') {
      try {
        await native!.allowControl(request.id);
      } catch {
        allow = false;
        setNotice('Revisa el permiso de accesibilidad del sistema y vuelve a intentarlo.');
      }
    }
    if (
      channel.readyState !== 'open' ||
      current.current !== owner ||
      current.current.pending !== request
    ) {
      if (request.kind === 'control') {
        void native?.revokeControl().catch(() => undefined);
      }
      return;
    }
    delete current.current.pending;
    if (allow && (request.kind !== 'capture' || native)) {
      current.current[request.kind] = request.id;
    }
    if (allow && request.kind === 'capture' && !native) {
      setNotice('Has autorizado una captura.');
    }
    send({ ...request, type: 'decision', allow });
    refresh();
  }
  const { pending, record, control, capture } = current.current;
  return (
    <section
      aria-label="Permisos de la sesión"
      aria-live="polite"
      className="mt-6 space-y-3 border-t border-line pt-4"
    >
      <h2 className="text-lg font-semibold">Permisos de la sesión</h2>
      {!pending && !record && !control && !capture && (
        <p className="text-sm text-ink-secondary">Solo estás compartiendo la pantalla.</p>
      )}
      {capture && (
        <p>
          {native?.kind === 'display'
            ? 'Has autorizado una captura de este monitor.'
            : 'Pon delante la ventana compartida para que el técnico guarde una imagen.'}{' '}
          <button className="action-stop" onClick={() => stop('capture')}>
            Cancelar captura
          </button>
        </p>
      )}
      {record && (
        <p>
          Grabación en curso.{' '}
          <button className="action-stop" onClick={() => stop('record')}>
            Detener grabación
          </button>
        </p>
      )}
      {control && (
        <p>
          Control activo. Pon delante la ventana compartida.{' '}
          <button className="action-stop" onClick={() => stop('control')}>
            Retirar control
          </button>
        </p>
      )}
      {pending && (
        <div className="space-y-3 bg-muted p-4">
          <p>{question[pending.kind]}</p>
          <div className="flex flex-wrap gap-2">
            <button className={button} onClick={() => void decide(false)}>
              Rechazar
            </button>
            <button className="action-primary" onClick={() => void decide(true)}>
              Permitir
            </button>
          </div>
        </div>
      )}
      {frameState === 'paused' && (
        <p>Para que el técnico vea la imagen, pon delante la ventana que has elegido.</p>
      )}
      {frameState === 'recovering' && (
        <p>
          {native?.kind === 'display'
            ? 'Lume está recuperando la imagen. Comprueba que el monitor sigue conectado.'
            : 'Lume está recuperando la imagen. Comprueba que la ventana compartida sigue abierta.'}
        </p>
      )}
      {notice && <p>{notice}</p>}
    </section>
  );
}
