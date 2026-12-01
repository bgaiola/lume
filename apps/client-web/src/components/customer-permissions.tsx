import {
  readAssistance,
  type AssistanceKind,
  type AssistanceMessage,
  type CaptureFrameState,
  type ManualInput,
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
    const inputs: { id: string; input: ManualInput }[] = [];
    let processing = false;
    async function flushInputs() {
      if (processing || !native) {
        return;
      }
      processing = true;
      try {
        while (active && inputs.length) {
          const next = inputs.shift()!;
          if (current.current.control !== next.id) {
            continue;
          }
          try {
            await native.input(next.id, next.input);
          } catch {
            if (active && current.current.control === next.id) {
              stop('control');
              setNotice('Control interrumpido. Puedes volver a autorizarlo.');
            }
          }
        }
      } finally {
        processing = false;
      }
    }
    const frame = (state: CaptureFrameState) => {
      setFrameState(state);
      send({ type: 'frame', state });
    };
    const ready = () => {
      send({ type: 'ready', control: native !== null });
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
        if (grants.pending || (m.kind === 'control' && !native) || grants[m.kind]) {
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
        const last = inputs.at(-1);
        // Keep the latest pointer position without dropping a click or typed character behind it.
        if (last?.id === m.id && last.input.kind === 'move' && m.input.kind === 'move') {
          last.input = m.input;
        } else if (inputs.length < 64) {
          inputs.push(m);
        } else {
          stop('control');
          inputs.length = 0;
          setNotice('Se ha detenido el control porque el equipo tarda en responder.');
          return;
        }
        void flushInputs();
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
      } catch (error) {
        allow = false;
        const needsAccessibility = String(error).includes('accessibility permission');
        setNotice(
          needsAccessibility && /Macintosh/.test(navigator.userAgent)
            ? 'Para permitir el control, activa Lume en Ajustes del Sistema > Privacidad y seguridad > Accesibilidad. Después, vuelve a solicitar el control desde el iPhone u ordenador del técnico.'
            : 'Comprueba que la pantalla sigue disponible. Vuelve a Lume y acepta la nueva solicitud de control.',
        );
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
          {native?.kind === 'display'
            ? 'Control activo. Deja visible en este monitor la ventana que quieres que maneje el técnico.'
            : 'Control activo. Pon delante la ventana compartida.'}{' '}
          <button className="action-stop" onClick={() => stop('control')}>
            Retirar control
          </button>
        </p>
      )}
      {pending && (
        <div className="space-y-3 bg-muted p-4">
          <p>
            {pending.kind === 'control' && native?.kind === 'display'
              ? '¿Permites al técnico usar el ratón y el teclado en el monitor compartido? Puedes retirar el control en cualquier momento.'
              : question[pending.kind]}
          </p>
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
