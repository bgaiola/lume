import { manualInput, namedKeys, safeFileName, type ManualInput } from '@lume/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import commands from '../../../desktop/src-tauri/engine/tests/commands.json';
import names from '../../../desktop/src-tauri/engine/tests/file-names.json';
import samples from '../../../desktop/src-tauri/engine/tests/manual-input.json';

type Call = {
  command: string;
  args: Record<string, unknown>;
  options?: unknown;
  resolve(value?: unknown): void;
  reject(error: unknown): void;
};

/** The native side. Commands succeed at once except the ones a test wants to answer itself. */
class Native {
  calls: Call[] = [];
  held = new Set(['share_frame']);
  invoke = (command: string, args: Record<string, unknown> = {}, options?: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      this.calls.push({ command, args, options, resolve, reject });
      if (!this.held.has(command)) {
        resolve(undefined);
      }
    });
  of(command: string) {
    return this.calls.filter((call) => call.command === command);
  }
  last(command: string) {
    return this.of(command).at(-1)!;
  }
}

class FakeTrack extends EventTarget {
  contentHint = '';
  stopped = false;
  stop() {
    this.stopped = true;
  }
}

/** Remembers what was painted, in order. */
class FakeCanvas {
  width = 300;
  height = 150;
  painted: string[] = [];
  requestedRate = 0;
  track = new FakeTrack();
  context = {
    canvas: this,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: '',
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    closePath: () => undefined,
    stroke: () => undefined,
    fillRect: () => this.painted.push('black'),
    drawImage: (picture: { name: string }) => this.painted.push(picture.name),
    translate: (x: number, y: number) => this.painted.push(`pointer ${x},${y}`),
    scale: (size: number) => this.painted.push(`size ${size}`),
    fill: () => this.painted.push(`filled ${this.context.fillStyle}`),
  };
  getContext() {
    return this.context;
  }
  captureStream(rate: number) {
    this.requestedRate = rate;
    return { getTracks: () => [this.track], getVideoTracks: () => [this.track] };
  }
}

const PAUSED = 0;
const PICTURE = 1;
const SAME = 2;
const SECURE = 3;
const GRANT = 'grant-1';

function frame(
  kind: number,
  sequence: number,
  { x = -1, y = -1, generation = 1, jpeg = '' }: Record<string, never> | FrameParts = {},
): ArrayBuffer {
  const text = new TextEncoder().encode(jpeg);
  const bytes = new Uint8Array(17 + text.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = kind;
  view.setUint32(1, sequence, true);
  view.setFloat32(5, x, true);
  view.setFloat32(9, y, true);
  view.setUint32(13, generation, true);
  bytes.set(text, 17);
  return bytes.buffer;
}
type FrameParts = { x?: number; y?: number; generation?: number; jpeg?: string };

let native: Native;
let canvas: FakeCanvas;
let page: EventTarget & Record<string, unknown>;
let closed: string[];

function load(bridge: 'electron' | 'tauri' = 'tauri') {
  page = Object.assign(new EventTarget(), {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    [bridge === 'tauri' ? '__TAURI_INTERNALS__' : 'lumeDesktop']: { invoke: native.invoke },
  });
  vi.stubGlobal('window', page);
  return import('./desktop-share');
}
/** Lets every pending promise run without letting any timer fire. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function answer(raw: unknown) {
  native.last('share_frame').resolve(raw);
  await settle();
}
async function begin(kind: 'display' | 'window' = 'display') {
  const { openNativeShare } = await load();
  const share = await openNativeShare({ kind, id: 7 });
  await settle();
  return share;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  native = new Native();
  canvas = new FakeCanvas();
  closed = [];
  vi.stubGlobal('document', { createElement: () => canvas });
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const name = await blob.text();
    const [width, height] = name.includes('x') ? name.split('x').map(Number) : [1920, 1080];
    return { name, width, height, close: () => closed.push(name) };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the frames of a native share', () => {
  it('reads kind, sequence, pointer and picture, and asks for what comes next', async () => {
    const share = await begin();
    expect(native.of('begin_display_share')[0]?.args).toMatchObject({ displayId: 7 });
    expect(native.last('share_frame').args).toMatchObject({ after: 0 });
    expect(share.frameState).toBe('recovering');

    await answer(frame(PICTURE, 41, { x: 0.5, y: 0.25, jpeg: '1536x864' }));

    expect(share.frameState).toBe('visible');
    expect([canvas.width, canvas.height]).toEqual([1536, 864]);
    expect(native.last('share_frame').args).toMatchObject({ after: 41 });
    expect(native.last('share_frame').args.session).toBe(
      native.of('begin_display_share')[0]?.args.session,
    );
  });

  it('draws the arrow over the picture with its tip on the point', async () => {
    await begin();
    canvas.painted = [];
    await answer(frame(PICTURE, 1, { x: 1, y: 0.5, jpeg: '1536x865' }));
    expect(canvas.painted).toEqual(['1536x865', 'pointer 1535,432', 'size 1', 'filled #fff']);

    canvas.painted = [];
    await answer(frame(PICTURE, 2, { x: 0, y: 0, jpeg: '3072x1728' }));
    expect(canvas.painted).toEqual(['3072x1728', 'pointer 0,0', 'size 2', 'filled #fff']);

    canvas.painted = [];
    await answer(frame(PICTURE, 3, { jpeg: 'without pointer' }));
    expect(canvas.painted).toEqual(['without pointer']);
  });

  it('moves the pointer without decoding the picture again', async () => {
    await begin();
    await answer(frame(PICTURE, 1, { x: 0, y: 0, jpeg: 'desk' }));
    canvas.painted = [];
    await answer(frame(SAME, 2, { x: 0.5, y: 0, jpeg: '' }));
    expect(canvas.painted.slice(0, 2)).toEqual(['desk', 'pointer 960,0']);
    expect(closed).toEqual([]);
  });

  it('paints a still picture once a second, for whoever connects later', async () => {
    await begin();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    canvas.painted = [];
    for (let turn = 0; turn < 8; turn += 1) {
      await wait(250);
      await answer(frame(SAME, 1));
    }
    expect(canvas.painted).toEqual(['desk', 'desk']);
  });

  it('accepts the list of numbers Tauri sends when its fast channel is not available', async () => {
    const share = await begin();
    await answer([...new Uint8Array(frame(PICTURE, 9, { jpeg: 'desk' }))]);
    expect(share.frameState).toBe('visible');
    expect(native.last('share_frame').args).toMatchObject({ after: 9 });
  });

  it('streams up to thirty pictures a second and favours sharp text', async () => {
    const share = await begin();
    expect(canvas.requestedRate).toBe(30);
    expect(share.stream.getVideoTracks()[0]?.contentHint).toBe('detail');
  });

  it('keeps one question in flight, however long the answer takes', async () => {
    await begin();
    await wait(5_000);
    expect(native.of('share_frame')).toHaveLength(1);
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    expect(native.of('share_frame')).toHaveLength(2);
  });

  it('hides the picture after a second and a half without an answer', async () => {
    const share = await begin();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    await wait(1_499);
    expect(share.frameState).toBe('visible');
    await wait(1);
    expect(share.frameState).toBe('recovering');
    expect(canvas.painted.at(-1)).toBe('black');

    await answer(frame(SAME, 1));
    expect(share.frameState).toBe('visible');
    expect(canvas.painted.at(-1)).toBe('desk');
  });

  it('fails twelve seconds after losing the picture', async () => {
    const share = await begin();
    const ended = vi.fn();
    const trackEnded = vi.fn();
    share.onEnded(ended);
    canvas.track.addEventListener('ended', trackEnded);
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));

    await wait(1_500 + 11_999);
    expect(ended).not.toHaveBeenCalled();
    await wait(1);
    expect(ended).toHaveBeenCalledOnce();
    expect(trackEnded).toHaveBeenCalledOnce();
    expect(share.captureFailed).toBe(true);
    expect(canvas.track.stopped).toBe(true);
    expect(native.of('end_share')).toHaveLength(1);

    const late = vi.fn();
    share.onEnded(late);
    await settle();
    expect(late).toHaveBeenCalledOnce();
  });

  it('fails twelve seconds after the start when no picture ever comes', async () => {
    const share = await begin();
    await wait(12_000);
    expect(share.captureFailed).toBe(true);
  });

  it('insists after an error, and still fails after twelve seconds', async () => {
    const share = await begin();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    native.last('share_frame').reject('Capture interrupted');
    await settle();
    expect(share.frameState).toBe('recovering');
    expect(native.of('share_frame')).toHaveLength(2);
    await wait(350);
    expect(native.of('share_frame')).toHaveLength(3);

    for (let turn = 0; turn < 40 && !share.captureFailed; turn += 1) {
      native.last('share_frame').reject('Capture interrupted');
      await wait(350);
    }
    expect(share.captureFailed).toBe(true);
  });

  it('ends at once when the native side says the session ended', async () => {
    const share = await begin();
    const ended = vi.fn();
    share.onEnded(ended);
    native.last('share_frame').reject('Session ended: Window closed');
    await settle();
    expect(ended).toHaveBeenCalledOnce();
    expect(share.captureFailed).toBe(true);
  });

  it('says why the picture is hidden, and waits as long as the person needs', async () => {
    const share = await begin('window');
    expect(native.of('begin_share')[0]?.args).toMatchObject({ windowId: 7 });
    const states: string[] = [];
    share.onFrameState((state) => states.push(state));
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    await answer(frame(PAUSED, 2));
    expect(canvas.painted.at(-1)).toBe('black');
    for (let turn = 0; turn < 80; turn += 1) {
      await wait(250);
      await answer(frame(SECURE, 3));
    }
    expect(share.captureFailed).toBe(false);
    await answer(frame(PICTURE, 4, { jpeg: 'desk again' }));
    expect(states).toEqual(['recovering', 'visible', 'paused', 'secure', 'visible']);
  });

  it('never shows an old picture again after a pause', async () => {
    const share = await begin();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    await answer(frame(SECURE, 2));
    await answer(frame(SAME, 2));
    expect(share.frameState).toBe('recovering');
    expect(canvas.painted.at(-1)).toBe('black');
    expect(native.last('share_frame').args).toMatchObject({ after: 0 });
  });

  it('refuses an answer it does not understand', async () => {
    const share = await begin();
    await answer(new ArrayBuffer(3));
    expect(share.frameState).toBe('recovering');
    await wait(350);
    expect(native.of('share_frame')).toHaveLength(2);
  });

  it('stops for good, by itself when the page goes away', async () => {
    const share = await begin();
    const ended = vi.fn();
    share.onEnded(ended);
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    page.dispatchEvent(new Event('pagehide'));
    share.stop();
    await answer(frame(PICTURE, 2, { jpeg: 'late' }));
    await wait(20_000);
    expect(native.of('end_share')).toHaveLength(1);
    expect(native.of('share_frame')).toHaveLength(2);
    expect(canvas.track.stopped).toBe(true);
    expect(canvas.painted).not.toContain('late');
    expect(ended).not.toHaveBeenCalled();
    expect(share.captureFailed).toBe(false);
  });
});

describe('actions on a native share', () => {
  const move = (x: number): ManualInput => ({ kind: 'move', x, y: 0.5 });
  const click: ManualInput = { kind: 'click', x: 0.5, y: 0.5, button: 'left' };
  const up: ManualInput = { kind: 'up', x: 0.5, y: 0.5, button: 'left' };
  const events = () => native.of('manual_input').map((call) => call.args.event);

  it('needs a picture on screen, except to let go of a button', async () => {
    const share = await begin();
    await share.input(GRANT, click);
    expect(events()).toEqual([]);
    await share.input(GRANT, up);
    expect(events()).toEqual([up]);

    await answer(frame(PICTURE, 1, { generation: 6, jpeg: 'desk' }));
    await share.input(GRANT, click);
    expect(native.last('manual_input').args).toMatchObject({
      id: GRANT,
      generation: 6,
      event: click,
    });
    await answer(frame(PAUSED, 2));
    await share.input(GRANT, click);
    share.stop();
    await share.input(GRANT, up);
    expect(events()).toEqual([up, click]);
  });

  it('delivers them in order, and only the last of the movements that had to wait', async () => {
    const share = await begin();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    native.held.add('manual_input');
    const sent = [move(0.1), move(0.2), move(0.3), click, move(0.4), up].map((event) =>
      share.input(GRANT, event),
    );
    await settle();
    expect(events()).toEqual([move(0.3)]);
    for (let turn = 0; turn < 4; turn += 1) {
      native.last('manual_input').resolve();
      await settle();
    }
    expect(events()).toEqual([move(0.3), click, move(0.4), up]);
    await Promise.all(sent);
  });

  it('tells who asked that an action was refused, and carries on with the next', async () => {
    const share = await begin();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    native.held.add('manual_input');
    const refused = share.input(GRANT, click);
    const next = share.input(GRANT, up);
    await settle();
    native.last('manual_input').reject('Elevated window');
    await expect(refused).rejects.toThrow('Elevated window');
    await settle();
    native.last('manual_input').resolve();
    await next;
    expect(events()).toEqual([click, up]);
  });
});

describe('changing the shared monitor', () => {
  const click: ManualInput = { kind: 'click', x: 0.5, y: 0.5, button: 'left' };

  async function sharing() {
    const share = await begin();
    await answer(frame(PICTURE, 10, { generation: 1, jpeg: 'monitor A' }));
    native.held.add('switch_display');
    return share;
  }

  it('hides the old monitor at once and shows the new one when its picture arrives', async () => {
    const share = await sharing();
    const { stream } = share;
    const change = share.switchDisplay(8);
    expect(share.frameState).toBe('recovering');
    expect(canvas.painted.at(-1)).toBe('black');
    await settle();
    expect(native.last('switch_display').args).toMatchObject({ displayId: 8 });

    // The question that was in flight answers with the old monitor.
    await answer(frame(PICTURE, 11, { generation: 1, jpeg: 'monitor A again' }));
    expect(share.frameState).toBe('recovering');
    expect(canvas.painted).not.toContain('monitor A again');
    expect(native.of('share_frame')).toHaveLength(2);
    await share.input(GRANT, click);
    expect(native.of('manual_input')).toHaveLength(0);

    native.last('switch_display').resolve();
    await change;
    await settle();
    expect(share.source).toEqual({ kind: 'display', id: 8 });
    expect(share.stream).toBe(stream);
    expect(share.frameState).toBe('recovering');
    expect(native.last('share_frame').args).toMatchObject({ after: 0 });
    await answer(frame(PICTURE, 12, { generation: 2, jpeg: 'monitor B' }));
    expect(share.frameState).toBe('visible');
    expect(canvas.painted.at(-1)).toBe('monitor B');
    await share.input(GRANT, click);
    expect(native.last('manual_input').args).toMatchObject({ generation: 2 });
  });

  it('discards a picture that was asked for before the change finished', async () => {
    const share = await sharing();
    const change = share.switchDisplay(8);
    await settle();
    const early = native.last('share_frame');
    native.last('switch_display').resolve();
    await change;
    early.resolve(frame(PICTURE, 11, { generation: 1, jpeg: 'monitor A again' }));
    await settle();
    expect(share.frameState).toBe('recovering');
    expect(canvas.painted).not.toContain('monitor A again');
  });

  it('makes two changes one after the other, and the failure of one opens nothing', async () => {
    const share = await sharing();
    const first = share.switchDisplay(8);
    const second = share.switchDisplay(9);
    const failed = expect(first).rejects.toThrow('Display unavailable');
    await settle();
    expect(native.of('switch_display')).toHaveLength(1);
    await answer(frame(PICTURE, 11, { generation: 1, jpeg: 'monitor A again' }));

    native.last('switch_display').reject('Display unavailable');
    await failed;
    await settle();
    expect(native.of('switch_display').map((call) => call.args.displayId)).toEqual([8, 9]);
    expect(share.frameState).toBe('recovering');
    expect(native.of('share_frame')).toHaveLength(2);

    native.last('switch_display').resolve();
    await second;
    await settle();
    expect(share.source).toEqual({ kind: 'display', id: 9 });
    await answer(frame(PICTURE, 12, { generation: 2, jpeg: 'monitor C' }));
    expect(share.frameState).toBe('visible');
  });

  it('after a failure waits for a new picture of the monitor it still has', async () => {
    const share = await sharing();
    const change = expect(share.switchDisplay(8)).rejects.toThrow('Display unavailable');
    await settle();
    native.last('switch_display').reject('Display unavailable');
    await change;
    await answer(frame(SAME, 10, { generation: 1 }));
    expect(share.source).toEqual({ kind: 'display', id: 7 });
    expect(share.frameState).toBe('recovering');
    expect(native.last('share_frame').args).toMatchObject({ after: 0 });
    await answer(frame(PICTURE, 11, { generation: 1, jpeg: 'monitor A again' }));
    expect(share.frameState).toBe('visible');
  });

  it('asks for everything again when the monitor itself changed', async () => {
    const share = await sharing();
    await answer(frame(SAME, 11, { generation: 2 }));
    expect(share.frameState).toBe('recovering');
    expect(native.last('share_frame').args).toMatchObject({ after: 0 });
  });

  it('ends the share when a change never finishes', async () => {
    const share = await sharing();
    void share.switchDisplay(8).catch(() => undefined);
    await wait(12_000);
    expect(share.captureFailed).toBe(true);
  });
});

describe('the other native commands', () => {
  it('hands received files over in order, the way each shell expects them', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    native.held.add('file_begin');

    let { openNativeFile } = await load('tauri');
    let opening = openNativeFile('informe.pdf', 3);
    native.last('file_begin').resolve(5);
    let file = await opening;
    void file.write(bytes);
    await file.finish();
    expect(native.last('file_write')).toMatchObject({
      args: bytes,
      options: { headers: { token: '5' } },
    });
    expect(native.last('file_finish').args).toEqual({ token: 5 });

    vi.resetModules();
    ({ openNativeFile } = await load('electron'));
    opening = openNativeFile('informe.pdf', 3);
    native.last('file_begin').resolve(6);
    file = await opening;
    await file.write(bytes);
    expect(native.last('file_write').args).toEqual({ token: 6, bytes });
  });

  it('gives errors the same text in both shells', async () => {
    native.held.add('open_external');
    const { openExternal } = await load('electron');
    const opening = expect(openExternal('https://example.com')).rejects.toThrow(
      /^Address not allowed$/,
    );
    native
      .last('open_external')
      .reject(
        new Error("Error invoking remote method 'open_external': Error: Address not allowed"),
      );
    await opening;
  });

  it('announces the code of a session link until told otherwise', async () => {
    const { hearLinks, onOpenCode } = await load();
    hearLinks();
    const listener = vi.fn();
    const silence = onOpenCode(listener);
    const link = Object.assign(new Event('lume:open-code'), { detail: 'K7M2P' });
    page.dispatchEvent(link);
    silence();
    page.dispatchEvent(link);
    expect(listener.mock.calls).toEqual([['K7M2P']]);
  });

  it('keeps the link that arrived before anybody asked', async () => {
    const { hearLinks, onOpenCode } = await load();
    hearLinks();
    for (const detail of ['K7M2P', 'Q4R8T']) {
      page.dispatchEvent(Object.assign(new Event('lume:open-code'), { detail }));
    }
    const [first, second] = [vi.fn(), vi.fn()];
    onOpenCode(first)();
    onOpenCode(second);
    expect(first.mock.calls).toEqual([['Q4R8T']]);
    expect(second).not.toHaveBeenCalled();
  });
});

/**
 * The interface hands each action to the desktop engine without touching it, and nothing but these
 * tests compares both sides. The engine checks the same samples in Rust.
 */
describe('what the desktop engine understands', () => {
  const accepted: Record<string, unknown>[] = samples.accepted;

  it('is what the protocol accepts, field by field', () => {
    for (const sample of accepted) {
      expect(manualInput.parse(sample)).toEqual(sample);
    }
    for (const sample of samples.refused) {
      expect(manualInput.safeParse(sample).success, JSON.stringify(sample)).toBe(false);
    }
  });

  it('covers every action and every field of the protocol', () => {
    for (const { shape } of manualInput.options) {
      const kind = shape.kind.value;
      const ofKind = accepted.filter((sample) => sample.kind === kind);
      expect(ofKind, kind).not.toHaveLength(0);
      for (const [field, schema] of Object.entries(shape)) {
        expect(
          ofKind.some((sample) => field in sample),
          `${kind} with ${field}`,
        ).toBe(true);
        if (schema.safeParse(undefined).success) {
          expect(
            ofKind.some((sample) => !(field in sample)),
            `${kind} without ${field}`,
          ).toBe(true);
        }
      }
    }
  });

  it('includes each command the interface sends, with its arguments', async () => {
    const session = '11111111-1111-4111-8111-111111111111';
    const id = '22222222-2222-4222-8222-222222222222';
    vi.stubGlobal('crypto', { randomUUID: () => session });
    native.held.add('file_begin');
    const lume = await load('electron');
    await lume.deviceInfo();
    await lume.shareWindows();
    await lume.shareDisplays();
    const share = await lume.openNativeShare({ kind: 'display', id: 7 });
    await settle();
    await answer(frame(PICTURE, 1, { jpeg: 'desk' }));
    await share.allowControl(id);
    await share.input(id, { kind: 'move', x: 0.5, y: 0.25 });
    await share.revokeControl();
    await share.allowClipboard(id);
    await share.readClipboard(id);
    await share.writeClipboard(id, 'hola');
    await share.revokeClipboard();
    await share.switchDisplay(8);
    share.stop();
    (await lume.openNativeShare({ kind: 'window', id: 7 })).stop();
    await lume.setCompactWindow(true);
    await lume.restartElevated('K7M2P');
    await lume.openExternal('https://lumeapp.es/ayuda');
    const opening = lume.openNativeFile('informe.pdf', 3);
    native.last('file_begin').resolve(1);
    const file = await opening;
    await file.write(new Uint8Array(3));
    await file.finish();
    await file.cancel();
    await file.reveal();

    const sent = new Map<string, unknown>();
    for (const { command, args } of native.calls) {
      // The content of a file goes apart.
      const { bytes: _, ...rest } = args;
      sent.set(command, sent.get(command) ?? rest);
    }
    const known = commands.map(({ command, args }) => [command, args ?? {}]);
    expect([...sent]).toEqual(known);
  });

  it('includes every key with a name', () => {
    expect(samples.namedKeys).toEqual([...namedKeys]);
  });

  it('names received files the same way', () => {
    for (const [name, expected] of names) {
      expect(safeFileName(name ?? ''), JSON.stringify(name)).toBe(expected);
    }
  });
});
