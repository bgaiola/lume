import type { CaptureFrameState, ManualInput } from '@lume/protocol';

type Bridge = { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
const host = window as Window & { lumeDesktop?: Bridge; __TAURI_INTERNALS__?: Bridge };
const bridge = host.lumeDesktop ?? host.__TAURI_INTERNALS__;
export const isDesktop = Boolean(bridge);
export interface ShareWindow {
  id: number;
  title: string;
  app: string;
}
export const shareWindows = () => bridge!.invoke<ShareWindow[]>('share_windows');
export const shareDisplays = () =>
  bridge!.invoke<{ id: number; title: string }[]>('share_displays');
export type ShareSource = { kind: 'display' | 'window'; id: number };

export interface NativeShare {
  readonly kind: ShareSource['kind'];
  stream: MediaStream;
  readonly frameState: CaptureFrameState;
  readonly captureFailed: boolean;
  onFrameState(listener: (state: CaptureFrameState) => void): () => void;
  allowControl(id: string): Promise<void>;
  revokeControl(): Promise<void>;
  input(id: string, event: ManualInput): Promise<void>;
  stop(): void;
}

const recoveryTimeoutMs = 12_000;
export async function openNativeShare(source: ShareSource): Promise<NativeShare> {
  const session = crypto.randomUUID();
  const invoke = <T>(name: string, args = {}) => bridge!.invoke<T>(name, { session, ...args });
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context || typeof canvas.captureStream !== 'function') {
    throw new Error('UNSUPPORTED');
  }
  let stopped = false;
  let captureFailed = false;
  let timer = 0;
  let slowFrame = 0;
  let deadline = 0;
  let stream: MediaStream | undefined;
  let frameState: CaptureFrameState = 'recovering';
  const listeners = new Set<(state: CaptureFrameState) => void>();
  function publish(state: CaptureFrameState) {
    if (frameState !== state) {
      frameState = state;
      listeners.forEach((listener) => listener(state));
    }
  }
  function mask(state: 'paused' | 'recovering') {
    context!.fillStyle = 'black';
    context!.fillRect(0, 0, canvas.width, canvas.height);
    publish(state);
  }
  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    window.clearTimeout(timer);
    window.clearTimeout(slowFrame);
    window.clearTimeout(deadline);
    window.removeEventListener('pagehide', stop);
    stream?.getTracks().forEach((track) => track.stop());
    listeners.clear();
    void invoke('end_share').catch(() => undefined);
  };
  const failed = () => {
    if (stopped) {
      return;
    }
    captureFailed = true;
    const track = stream?.getVideoTracks()[0];
    stop();
    track?.dispatchEvent(new Event('ended'));
  };
  function recovering() {
    if (stopped) {
      return;
    }
    mask('recovering');
    if (!deadline) {
      deadline = window.setTimeout(failed, recoveryTimeoutMs);
    }
  }
  async function paint() {
    // Tauri's custom protocol returns ArrayBuffer. Its macOS postMessage fallback returns numbers.
    const raw = await invoke<ArrayBuffer | number[]>('share_frame');
    const frame = Array.isArray(raw) ? Uint8Array.from(raw) : raw;
    if (stopped) {
      return;
    }
    if (frame.byteLength === 0) {
      mask('paused');
    } else {
      const bitmap = await createImageBitmap(new Blob([frame], { type: 'image/jpeg' }));
      try {
        if (stopped) {
          return;
        }
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        context!.drawImage(bitmap, 0, 0);
        publish('visible');
      } finally {
        bitmap.close();
      }
    }
    window.clearTimeout(deadline);
    deadline = 0;
  }
  const tick = async () => {
    // Hide stale content even if a native call or image decoder never returns. One call in flight.
    slowFrame = window.setTimeout(recovering, 1500);
    try {
      await paint();
    } catch (error) {
      if (stopped) {
        return;
      }
      if (String(error).includes('Session ended')) {
        failed();
        return;
      }
      recovering();
    } finally {
      window.clearTimeout(slowFrame);
    }
    if (!stopped) {
      timer = window.setTimeout(tick, frameState === 'recovering' ? 350 : 90);
    }
  };
  if (source.kind === 'display') {
    await invoke('begin_display_share', { displayId: source.id });
  } else {
    await invoke('begin_share', { windowId: source.id });
  }
  try {
    window.addEventListener('pagehide', stop);
    canvas.width = 480;
    canvas.height = 270;
    mask('recovering');
    stream = canvas.captureStream(10);
    void tick();
    return {
      kind: source.kind,
      stream,
      get frameState() {
        return frameState;
      },
      get captureFailed() {
        return captureFailed;
      },
      onFrameState(listener) {
        listeners.add(listener);
        listener(frameState);
        return () => {
          listeners.delete(listener);
        };
      },
      stop,
      allowControl: (id) => invoke('grant_control', { id }),
      revokeControl: () => invoke('revoke_control'),
      input: (id, event) =>
        frameState === 'visible' && !stopped
          ? invoke('manual_input', { id, event })
          : Promise.resolve(),
    };
  } catch (error) {
    stop();
    throw error;
  }
}
