import type { ManualInput } from '@lume/protocol';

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

export interface NativeShare {
  stream: MediaStream;
  allowControl(id: string): Promise<void>;
  revokeControl(): Promise<void>;
  input(id: string, event: ManualInput): Promise<void>;
  stop(): void;
}

export async function openWindowShare(windowId: number): Promise<NativeShare> {
  const session = crypto.randomUUID();
  const invoke = <T>(name: string, args = {}) => bridge!.invoke<T>(name, { session, ...args });
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context || typeof canvas.captureStream !== 'function') {
    throw new Error('UNSUPPORTED');
  }
  let stopped = false;
  let timer = 0;
  let stream: MediaStream | undefined;
  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    window.clearTimeout(timer);
    window.removeEventListener('pagehide', stop);
    stream?.getTracks().forEach((track) => track.stop());
    void invoke('end_share').catch(() => undefined);
  };
  async function paint() {
    const frame = await invoke<ArrayBuffer>('share_frame');
    if (stopped) {
      return;
    }
    const bitmap = await createImageBitmap(new Blob([frame], { type: 'image/jpeg' }));
    if (!stopped) {
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      context!.drawImage(bitmap, 0, 0);
    }
    bitmap.close();
  }
  const tick = async () => {
    try {
      await paint();
      if (!stopped) {
        timer = window.setTimeout(() => void tick(), 90);
      }
    } catch {
      const track = stream?.getVideoTracks()[0];
      stop();
      track?.dispatchEvent(new Event('ended'));
    }
  };
  await invoke('begin_share', { windowId });
  try {
    window.addEventListener('pagehide', stop);
    await paint();
    stream = canvas.captureStream(10);
    timer = window.setTimeout(() => void tick(), 90);
    return {
      stream,
      stop,
      allowControl: (id) => invoke('grant_control', { id }),
      revokeControl: () => invoke('revoke_control'),
      input: (id, event) => invoke('manual_input', { id, event }),
    };
  } catch (error) {
    stop();
    throw error;
  }
}
