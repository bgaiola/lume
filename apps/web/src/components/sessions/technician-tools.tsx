import {
  readAssistance,
  type AssistanceKind,
  type AssistanceMessage,
  type CaptureFrameState,
  type ManualInput,
} from '@lume/protocol';
import { Camera, MousePointer2, Video } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { recordVideo, saveFile, snapshot } from './local-media';

type Grant = { id: string; active: boolean };
type Grants = Partial<Record<AssistanceKind, Grant>>;
const toolIcons = { control: MousePointer2, capture: Camera, record: Video };
const labels = {
  control: 'Solicitar control',
  capture: 'Capturar pantalla',
  record: 'Grabar sesión',
};

export function TechnicianTools({
  channel,
  videoRef,
  code,
  onCaptureStateChange,
}: {
  channel: RTCDataChannel;
  videoRef: RefObject<HTMLVideoElement>;
  code: string;
  onCaptureStateChange?: (state: CaptureFrameState | null) => void;
}) {
  const grants = useRef<Grants>({});
  const frameState = useRef<CaptureFrameState | null>(null);
  const captureStateChange = useRef(onCaptureStateChange);
  useEffect(() => {
    captureStateChange.current = onCaptureStateChange;
  }, [onCaptureStateChange]);
  const isDesktop = useRef(false);
  const writing = useRef<Grant | null>(null);
  const endRecording = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState<boolean | null>(null);
  const [notice, setNotice] = useState('');
  const [, render] = useState(0);
  const refresh = () => render((n) => n + 1);
  const send = useCallback(
    (msg: AssistanceMessage) => {
      if (channel.readyState === 'open') {
        channel.send(JSON.stringify(msg));
      }
    },
    [channel],
  );
  const file = useCallback(
    () => 'Lume-' + code + '-' + new Date().toISOString().replace(/:/g, '-'),
    [code],
  );
  const stop = useCallback(
    (kind: AssistanceKind) => {
      const grant = grants.current[kind];
      delete grants.current[kind];
      if (grant) {
        send({ type: 'stop', id: grant.id, kind });
      }
      if (kind === 'record') {
        endRecording.current?.();
      }
      refresh();
    },
    [send],
  );
  const capture = useCallback(
    async (grant: Grant) => {
      const video = videoRef.current;
      if (
        !video ||
        writing.current === grant ||
        (frameState.current && frameState.current !== 'visible')
      ) {
        return;
      }
      writing.current = grant;
      try {
        const blob = await snapshot(video, isDesktop.current && frameState.current === null);
        if (
          grants.current.capture !== grant ||
          channel.readyState !== 'open' ||
          (frameState.current && frameState.current !== 'visible')
        ) {
          return;
        }
        if (!blob) {
          setNotice('La ventana está oculta u oscura. Guarda la captura cuando veas el contenido.');
          return;
        }
        saveFile(blob, file() + '.png');
        stop('capture');
        setNotice('Captura lista en tus descargas.');
      } catch {
        if (grants.current.capture === grant) {
          stop('capture');
          setNotice('No se ha podido guardar la imagen.');
        }
      } finally {
        if (writing.current === grant) {
          writing.current = null;
        }
      }
    },
    [videoRef, file, stop, channel],
  );
  useEffect(() => {
    const video = videoRef.current;
    let live = true;
    const connected = () => send({ type: 'hello' });
    const frame = (state: CaptureFrameState | null) => {
      frameState.current = state;
      captureStateChange.current?.(state);
      refresh();
    };
    function reset() {
      grants.current = {};
      frame(null);
      endRecording.current?.();
      setReady(null);
      refresh();
    }
    async function receive(e: MessageEvent) {
      const m = readAssistance(e.data);
      if (!m) {
        return;
      }
      if (m.type === 'frame') {
        frame(m.state);
        return;
      }
      if (m.type === 'ready') {
        isDesktop.current = m.control;
        setReady(m.control);
        return;
      }
      if (m.type !== 'decision' && m.type !== 'stop') {
        return;
      }
      const grant = grants.current[m.kind];
      if (!grant || grant.id !== m.id) {
        return;
      }
      if (m.type === 'stop') {
        stop(m.kind);
        return;
      }
      if (grant.active) {
        return;
      }
      if (!m.allow) {
        stop(m.kind);
        setNotice('No se ha concedido el permiso.');
        return;
      }
      grant.active = true;
      refresh();
      try {
        if (!video) {
          throw new Error();
        }
        if (m.kind === 'capture') {
          if (isDesktop.current) {
            setNotice(
              'El cliente ha autorizado una captura. Pulsa Guardar imagen visible cuando veas la ventana compartida.',
            );
          } else {
            await capture(grant);
          }
        } else if (m.kind === 'record') {
          if (!(video.srcObject instanceof MediaStream)) {
            throw new Error();
          }
          endRecording.current = recordVideo(video.srcObject, (blob) => {
            if (blob) {
              saveFile(blob, file() + (blob.type.includes('mp4') ? '.mp4' : '.webm'));
            }
            endRecording.current = null;
            if (live) {
              if (grants.current.record === grant) {
                stop('record');
              }
              setNotice(
                blob ? 'Grabación lista en tus descargas.' : 'No se ha podido guardar el vídeo.',
              );
            }
          });
          setNotice('Grabando la pantalla compartida.');
        } else {
          setNotice(
            'Haz clic en la imagen para usar el ratón y el teclado. Escape termina el control.',
          );
        }
      } catch {
        stop(m.kind);
        setNotice('La herramienta no está disponible en este dispositivo.');
      }
    }
    function input(event: ManualInput) {
      const control = grants.current.control;
      if (
        control?.active &&
        (!frameState.current || frameState.current === 'visible') &&
        channel.bufferedAmount < 16_384
      ) {
        send({ type: 'input', id: control.id, input: event });
      }
    }
    function pointer(e: MouseEvent) {
      if (!video || !grants.current.control?.active || !video.videoWidth) {
        return;
      }
      const box = video.getBoundingClientRect();
      const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
      if (!scale) {
        return;
      }
      const width = scale * video.videoWidth,
        height = scale * video.videoHeight;
      const x = (e.clientX - box.left - (box.width - width) / 2) / width;
      const y = (e.clientY - box.top - (box.height - height) / 2) / height;
      if (x < 0 || x > 1 || y < 0 || y > 1) {
        return;
      }
      if (e.type === 'mousemove') {
        input({ kind: 'move', x, y });
        return;
      }
      e.preventDefault();
      video.focus();
      input({ kind: 'click', x, y, button: e.type === 'contextmenu' ? 'right' : 'left' });
    }
    function key(e: KeyboardEvent) {
      if (!grants.current.control?.active) {
        return;
      }
      if (e.key === 'Escape') {
        stop('control');
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.key === 'Tab') {
        return;
      }
      if (
        [...e.key].length !== 1 &&
        ![
          'Enter',
          'Backspace',
          'Delete',
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown',
          'Home',
          'End',
        ].includes(e.key)
      ) {
        return;
      }
      e.preventDefault();
      input({ kind: 'key', key: e.key });
    }
    const listen = (e: MessageEvent) => {
      void receive(e);
    };
    channel.addEventListener('message', listen);
    channel.addEventListener('open', connected);
    channel.addEventListener('close', reset);
    if (channel.readyState === 'open') {
      connected();
    }
    for (const event of ['mousemove', 'click', 'contextmenu'] as const) {
      video?.addEventListener(event, pointer);
    }
    video?.addEventListener('keydown', key);
    return () => {
      live = false;
      frameState.current = null;
      captureStateChange.current?.(null);
      for (const kind of ['control', 'record', 'capture'] as const) {
        stop(kind);
      }
      channel.removeEventListener('message', listen);
      channel.removeEventListener('open', connected);
      channel.removeEventListener('close', reset);
      for (const event of ['mousemove', 'click', 'contextmenu'] as const) {
        video?.removeEventListener(event, pointer);
      }
      video?.removeEventListener('keydown', key);
    };
  }, [channel, videoRef, file, send, stop, capture]);

  function request(kind: AssistanceKind) {
    if (kind === 'capture' && grants.current.capture?.active) {
      void capture(grants.current.capture);
      return;
    }
    if (grants.current[kind]) {
      stop(kind);
      return;
    }
    const id = crypto.randomUUID();
    grants.current[kind] = { id, active: false };
    send({ type: 'request', kind, id });
    setNotice('Esperando el permiso del cliente.');
    refresh();
  }
  return (
    <div aria-label="Herramientas de asistencia" className="space-y-2 border-t border-line py-2">
      <div className="grid gap-2">
        {(['control', 'capture', 'record'] as const).map((kind) => {
          const grant = grants.current[kind];
          const Icon = toolIcons[kind];
          const disabled =
            ready === null ||
            (kind === 'capture' &&
              grant?.active &&
              frameState.current !== null &&
              frameState.current !== 'visible') ||
            (kind === 'control' && !ready) ||
            (kind === 'record' && typeof MediaRecorder === 'undefined');
          const text = grant
            ? grant.active
              ? kind === 'control'
                ? 'Terminar control'
                : kind === 'capture'
                  ? 'Guardar imagen visible'
                  : 'Detener grabación'
              : 'Cancelar solicitud'
            : labels[kind];
          return (
            <button
              key={kind}
              disabled={disabled}
              onClick={() => request(kind)}
              className={
                grant?.active ? 'action-stop justify-start' : 'action-secondary justify-start'
              }
            >
              <Icon size={17} aria-hidden />
              {text}
            </button>
          );
        })}
      </div>
      {ready === true && frameState.current === null && (
        <p className="text-sm text-ink-secondary">
          Si ves la pantalla en negro, pide al cliente que ponga delante la ventana que ha
          elegido en Lume.
        </p>
      )}
      {ready === false && (
        <p className="text-xs text-ink-secondary">
          {frameState.current !== null
            ? 'El cliente está compartiendo el monitor en modo de solo visualización.'
            : 'Para usar el ratón y el teclado, el cliente necesita compartir una ventana desde la aplicación Lume.'}
        </p>
      )}
      <p role="status" className="text-sm">
        {notice}
      </p>
    </div>
  );
}
