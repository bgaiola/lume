import type { ManualInput } from '@lume/protocol';

type Options = { headers: Record<string, string> };
type Bridge = { invoke<T>(command: string, args?: unknown, options?: Options): Promise<T> };
const host = window as Window & { lumeDesktop?: Bridge; __TAURI_INTERNALS__?: Bridge };
const bridge = host.lumeDesktop ?? host.__TAURI_INTERNALS__;
export const isDesktop = Boolean(bridge);

/**
 * Errors keep these messages, whatever comes before or after them:
 *
 *  - `Local approval required`: the person has to be using Lume's window.
 *  - `Session ended`, `Permission ended`.
 *  - `Screen recording permission required`: macOS.
 *  - `Accessibility permission required`: macOS before 27.3.
 *  - `App control permission required`: macOS 27.3 and later, "System & App Protection Override".
 *  - `Input permission required`: macOS allows the previous one but not the mouse and keyboard.
 *  - `Application not allowed`: macOS lets Lume control some applications and this is not one.
 *  - `Elevated window`: Windows, a program opened as administrator.
 *  - `Lume in front`: Lume's window has the keyboard, and what was typed from afar went nowhere.
 *  - `No text in clipboard`, `Text too long`, `File too large`, `Disk error`.
 *
 * `Application not allowed`, `Elevated window` and `Lume in front` refuse one action. The grant
 * survives.
 */
async function call<T>(command: string, args?: unknown, options?: Options): Promise<T> {
  try {
    return await bridge!.invoke<T>(command, args, options);
  } catch (error) {
    // Tauri rejects with plain text. Electron puts a sentence of its own in front.
    const text = error instanceof Error ? error.message : String(error);
    throw new Error(text.replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
  }
}

export interface DeviceInfo {
  platform: 'windows' | 'macos' | 'linux';
  version: string;
  elevated: boolean;
}
export function deviceInfo(): Promise<DeviceInfo> {
  return call('device_info');
}

export interface ShareWindow {
  id: number;
  title: string;
  app: string;
}
export interface ShareDisplay {
  id: number;
  title: string;
  width: number;
  height: number;
  primary: boolean;
}
export function shareWindows(): Promise<ShareWindow[]> {
  return call('share_windows');
}
export function shareDisplays(): Promise<ShareDisplay[]> {
  return call('share_displays');
}

export type NativeSource = { kind: 'display' | 'window'; id: number };
/**
 * `paused`: the chosen window is covered or minimised.
 * `secure`: the system is asking the customer something on its own protected screen.
 * `recovering`: the picture stopped arriving.
 */
export type FrameState = 'visible' | 'paused' | 'secure' | 'recovering';

export interface NativeShare {
  /** Changes after `switchDisplay`. */
  readonly source: NativeSource;
  /** The same stream for the whole share. */
  readonly stream: MediaStream;
  readonly frameState: FrameState;
  readonly captureFailed: boolean;
  onFrameState(listener: (state: FrameState) => void): () => void;
  /** The share ended on its own. Not called after `stop`. */
  onEnded(listener: () => void): () => void;
  switchDisplay(id: number): Promise<void>;
  allowControl(id: string): Promise<void>;
  revokeControl(): Promise<void>;
  input(id: string, event: ManualInput): Promise<void>;
  allowClipboard(id: string): Promise<void>;
  revokeClipboard(): Promise<void>;
  readClipboard(id: string): Promise<string>;
  writeClipboard(id: string, text: string): Promise<void>;
  stop(): void;
}

/** What a person did, and on which picture. */
type Action = { id: string; generation: number; event: ManualInput };

const answerLimitMs = 1_500;
const recoveryLimitMs = 12_000;
const retryMs = 350;
/** A still picture is painted again this often, so whoever connects later receives one. */
const repaintMs = 1_000;

const headerBytes = 17;
const kinds = ['paused', 'picture', 'same', 'secure'] as const;

/** Kind, sequence, pointer as a fraction of the picture, generation and, for a picture, its JPEG. */
function readFrame(raw: ArrayBuffer | number[]) {
  // Tauri's custom protocol returns ArrayBuffer. Its macOS postMessage fallback returns numbers.
  const bytes = Array.isArray(raw) ? Uint8Array.from(raw) : new Uint8Array(raw);
  const kind = kinds[bytes[0] ?? -1];
  if (!kind || bytes.byteLength < headerBytes) {
    throw new Error('Unreadable frame');
  }
  const view = new DataView(bytes.buffer);
  return {
    kind,
    sequence: view.getUint32(1, true),
    x: view.getFloat32(5, true),
    y: view.getFloat32(9, true),
    generation: view.getUint32(13, true),
    jpeg: bytes.subarray(headerBytes),
  };
}

/** The capture never includes the pointer. Draws the usual arrow with its tip on the point. */
function drawPointer(context: CanvasRenderingContext2D, x: number, y: number) {
  const { width, height } = context.canvas;
  const size = Math.max(1, Math.min(width / 1536, height / 864));
  context.save();
  context.translate(Math.round(x * (width - 1)), Math.round(y * (height - 1)));
  context.scale(size, size);
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(0, 17);
  context.lineTo(3.9, 13.3);
  context.lineTo(6.5, 19.4);
  context.lineTo(9.1, 18.3);
  context.lineTo(6.5, 12.3);
  context.lineTo(12, 12.3);
  context.closePath();
  context.lineJoin = 'round';
  context.lineWidth = 2.4;
  context.strokeStyle = '#111';
  context.stroke();
  context.fillStyle = '#fff';
  context.fill();
  context.restore();
}

export async function openNativeShare(source: NativeSource): Promise<NativeShare> {
  const session = crypto.randomUUID();
  const invoke = <T>(name: string, args = {}) => call<T>(name, { session, ...args });
  const canvas = document.createElement('canvas');
  // In memory, because every picture is read to be sent. From any other, Safari 27 sends nothing.
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!context || typeof canvas.captureStream !== 'function') {
    throw new Error('UNSUPPORTED');
  }
  let current = source;
  let stopped = false;
  let captureFailed = false;
  let timer = 0;
  let slowFrame = 0;
  let deadline = 0;
  let stream: MediaStream | undefined;
  let frameState: FrameState = 'recovering';
  /** The last picture and the pointer, to draw them again when only one of them changes. */
  let picture: ImageBitmap | undefined;
  let pointer = { x: -1, y: -1 };
  let sequence = 0;
  let paintedAt = 0;
  /** What is painted belongs to this one. The native side refuses actions aimed at another. */
  let generation = 0;
  /** An answer asked for in an earlier epoch may show the previous monitor and is discarded. */
  let epoch = 0;
  let switches = 0;
  let lastSwitch: Promise<void> = Promise.resolve();
  let lastInput: Promise<void> = Promise.resolve();
  let waitingMove: { action: Action; done: Promise<void> } | undefined;
  const listeners = new Set<(state: FrameState) => void>();
  const endings = new Set<() => void>();
  function publish(state: FrameState) {
    if (frameState !== state) {
      frameState = state;
      listeners.forEach((listener) => listener(state));
    }
  }
  function mask(state: Exclude<FrameState, 'visible'>) {
    context!.fillStyle = 'black';
    context!.fillRect(0, 0, canvas.width, canvas.height);
    publish(state);
  }
  function forget() {
    picture?.close();
    picture = undefined;
  }
  function answered() {
    window.clearTimeout(deadline);
    deadline = 0;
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
    endings.clear();
    forget();
    void invoke('end_share').catch(() => undefined);
  };
  const failed = () => {
    if (stopped) {
      return;
    }
    captureFailed = true;
    const track = stream?.getVideoTracks()[0];
    const interested = [...endings];
    stop();
    track?.dispatchEvent(new Event('ended'));
    interested.forEach((listener) => listener());
  };
  function recovering() {
    if (stopped) {
      return;
    }
    mask('recovering');
    if (!deadline) {
      deadline = window.setTimeout(failed, recoveryLimitMs);
    }
  }
  /** Only a picture asked for from now on can be seen, and only then are actions accepted. */
  function lookAway() {
    epoch += 1;
    sequence = 0;
    forget();
    recovering();
  }
  /** The native side waits for something new, up to a quarter of a second, and sets the pace. */
  async function next() {
    const asked = epoch;
    const frame = readFrame(
      await invoke<ArrayBuffer | number[]>('share_frame', { after: sequence }),
    );
    if (stopped || asked !== epoch) {
      return;
    }
    if (frame.kind === 'paused' || frame.kind === 'secure') {
      sequence = frame.sequence;
      forget();
      mask(frame.kind);
      answered();
      return;
    }
    if (frame.kind === 'picture') {
      const jpeg = new Blob([frame.jpeg], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(jpeg);
      if (stopped || asked !== epoch) {
        bitmap.close();
        return;
      }
      forget();
      picture = bitmap;
      generation = frame.generation;
    }
    if (!picture || generation !== frame.generation) {
      // Also when the monitor changed its size or place: ask for the whole picture again.
      forget();
      sequence = 0;
      recovering();
      return;
    }
    const moved = frame.x !== pointer.x || frame.y !== pointer.y;
    const due = performance.now() - paintedAt >= repaintMs;
    sequence = frame.sequence;
    pointer = { x: frame.x, y: frame.y };
    if (frame.kind === 'picture' || moved || due || frameState !== 'visible') {
      if (canvas.width !== picture.width || canvas.height !== picture.height) {
        canvas.width = picture.width;
        canvas.height = picture.height;
      }
      context!.drawImage(picture, 0, 0);
      if (pointer.x >= 0 && pointer.y >= 0) {
        drawPointer(context!, pointer.x, pointer.y);
      }
      paintedAt = performance.now();
      publish('visible');
    }
    answered();
  }
  async function run() {
    while (!stopped) {
      if (switches) {
        await lastSwitch;
        continue;
      }
      // Hide stale content even if a native call or image decoder never returns. One call in flight.
      slowFrame = window.setTimeout(recovering, answerLimitMs);
      try {
        await next();
        window.clearTimeout(slowFrame);
      } catch (error) {
        window.clearTimeout(slowFrame);
        if (stopped) {
          return;
        }
        if (String(error).includes('Session ended')) {
          failed();
          return;
        }
        recovering();
        await new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, retryMs);
        });
      }
    }
  }
  /** One by one and in the order they were made: calls can overtake each other on the way. */
  function deliver(action: Action): Promise<void> {
    if (action.event.kind === 'move' && waitingMove) {
      // While an earlier action is being carried out, only the last position matters.
      waitingMove.action = action;
      return waitingMove.done;
    }
    const entry = { action, done: lastInput };
    waitingMove = action.event.kind === 'move' ? entry : undefined;
    entry.done = lastInput.then(async () => {
      if (waitingMove === entry) {
        waitingMove = undefined;
      }
      if (!stopped) {
        await invoke('manual_input', entry.action);
      }
    });
    lastInput = entry.done.catch(() => undefined);
    return entry.done;
  }
  if (source.kind === 'display') {
    await invoke('begin_display_share', { displayId: source.id });
  } else {
    await invoke('begin_share', { windowId: source.id });
  }
  try {
    window.addEventListener('pagehide', stop);
    canvas.width = 480;
    canvas.height = 270;
    recovering();
    stream = canvas.captureStream(30);
    const [track] = stream.getVideoTracks();
    if (track) {
      // Text has to stay readable: under pressure drop pictures, never sharpness.
      track.contentHint = 'detail';
    }
    void run();
    return {
      stream,
      get source() {
        return current;
      },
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
      onEnded(listener) {
        if (captureFailed) {
          queueMicrotask(listener);
        } else {
          endings.add(listener);
        }
        return () => {
          endings.delete(listener);
        };
      },
      switchDisplay(id) {
        // One at a time. Nothing is on screen until the last one finishes, well or badly.
        switches += 1;
        lookAway();
        const change = lastSwitch
          .then(() => invoke<void>('switch_display', { displayId: id }))
          .then(() => {
            current = { kind: 'display', id };
          })
          .finally(() => {
            switches -= 1;
            lookAway();
          });
        lastSwitch = change.catch(() => undefined);
        return change;
      },
      stop,
      allowControl: (id) => invoke('grant_control', { id }),
      revokeControl: () => invoke('revoke_control'),
      // Letting go of a button is always delivered. The rest needs a picture on screen.
      input: (id, event) =>
        !stopped && (frameState === 'visible' || event.kind === 'up')
          ? deliver({ id, generation, event })
          : Promise.resolve(),
      allowClipboard: (id) => invoke('grant_clipboard', { id }),
      revokeClipboard: () => invoke('revoke_clipboard'),
      readClipboard: (id) => invoke('clipboard_read', { id }),
      writeClipboard: (id, text) => invoke('clipboard_write', { id, text }),
    };
  } catch (error) {
    stop();
    throw error;
  }
}

/** Small, always on top and out of the way while sharing. `false` puts the window back. */
export function setCompactWindow(compact: boolean): Promise<void> {
  return call('sharing_window', { compact });
}

/** Windows only. Opens Lume again as administrator on the same session and closes this one. */
export function restartElevated(code: string): Promise<void> {
  return call('restart_elevated', { code });
}

/** Lume's own pages and downloads, in the browser. Any other address is refused. */
export function openExternal(url: string): Promise<void> {
  return call('open_external', { url });
}

export interface NativeFile {
  write(bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  cancel(): Promise<void>;
  reveal(): Promise<void>;
}
/** A file received from the technician, in the customer's Downloads folder. */
export async function openNativeFile(name: string, size: number): Promise<NativeFile> {
  const token = await call<number>('file_begin', { name, size });
  const send = (bytes: Uint8Array) =>
    host.lumeDesktop
      ? call<void>('file_write', { token, bytes })
      : call<void>('file_write', bytes, { headers: { token: String(token) } });
  // Calls can overtake each other on the way. Each piece waits for the one before.
  let last: Promise<void> = Promise.resolve();
  return {
    write(bytes) {
      last = last.then(() => send(bytes));
      return last;
    },
    async finish() {
      await last;
      await call('file_finish', { token });
    },
    cancel: () => call('file_cancel', { token }),
    reveal: () => call('file_reveal', { token }),
  };
}

let receive: ((code: string) => void) | null = null;
let unheard: string | null = null;

// The shell hands a link over once the page has loaded, and nothing is on the screen until later.
if (isDesktop) {
  window.addEventListener('lume:open-code', (event) => {
    const code = String((event as CustomEvent<string>).detail);
    if (receive) {
      receive(code);
    } else {
      unheard = code;
    }
  });
}

/**
 * A session link opened while Lume was already running, or the last one that nobody has heard yet.
 * The shell has checked the code.
 */
export function onOpenCode(listener: (code: string) => void): () => void {
  receive = listener;
  if (unheard) {
    listener(unheard);
    unheard = null;
  }
  return () => {
    receive = null;
  };
}
