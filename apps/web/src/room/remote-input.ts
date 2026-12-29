import { type KeyModifier, type ManualInput, type MouseButtonName } from '@lume/protocol';

import { modifiersThere, readKey, type Keyboards } from './keyboard';
import { placeInPicture, scaleOf, WheelNotches, type Place } from './picture';

export interface RemoteInputOptions {
  /** Receives mouse and fingers. */
  surface: HTMLElement;
  video: HTMLVideoElement;
  /**
   * Receives the keyboard. A real text field composes accents, works with any
   * keyboard layout and opens the keyboard of a phone.
   */
  field: HTMLTextAreaElement;
  keyboards: Keyboards;
  /** False with applications that only know how to click and press single keys. */
  complete: boolean;
  act: (input: ManualInput) => void;
  copy: (cut: boolean) => void;
  /** Null when there is nothing to read here: the customer's own clipboard is pasted. */
  paste: (text: string | null) => void;
  /** Whether pasting should look at this computer's clipboard at all. */
  sharesClipboard: () => boolean;
  letGo: () => void;
  /** Two fingers coming together or apart: that is for looking closer, here. */
  pinch: (center: Place, factor: number, dx: number, dy: number) => void;
}

const buttons: readonly (MouseButtonName | undefined)[] = ['left', 'middle', 'right'];
/** A character before the caret lets a phone's keyboard delete when nothing is written. */
const filler = '\u200b';
const longPressMs = 500;
const touchSlack = 8;
const pasteAnswerMs = 80;

export interface Pair extends Place {
  apart: number;
}

/** The point between two fingers, and how far apart they are. */
export function readPair(fingers: ReadonlyMap<number, Place>): Pair | null {
  const [a, b] = [...fingers.values()];
  return fingers.size === 2 && a && b
    ? {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      }
    : null;
}

/** Whichever moved first says what the gesture is: the distance, or the pair as a whole. */
export function meaningOf(start: Pair, now: Pair): 'pinch' | 'scroll' | null {
  if (Math.abs(now.apart - start.apart) > 24) {
    return 'pinch';
  }
  return Math.hypot(now.x - start.x, now.y - start.y) > 16 ? 'scroll' : null;
}

/** Turns what the technician does over the picture into actions on the other computer. */
export function listenToTechnician(options: RemoteInputOptions): () => void {
  const { surface, video, field, keyboards, complete, act } = options;
  const listening = new AbortController();
  const on = <Name extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    name: Name,
    listener: (event: HTMLElementEventMap[Name]) => void,
    extra: AddEventListenerOptions = {},
  ) => target.addEventListener(name, listener, { signal: listening.signal, ...extra });

  const placeAt = (event: { clientX: number; clientY: number }, clamp = false) =>
    placeInPicture(
      video.getBoundingClientRect(),
      { width: video.videoWidth, height: video.videoHeight },
      { x: event.clientX, y: event.clientY },
      clamp,
    );

  /* ---- Movement: one position per frame is all anybody can see ---- */
  let position: Place | null = null;
  const wheel = new WheelNotches();
  let wheelAt: { place: Place; modifiers: KeyModifier[] } | null = null;
  let frame = 0;
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (position) {
      act({ kind: 'move', ...position });
      position = null;
    }
    const notches = wheelAt && wheel.take();
    if (wheelAt && notches) {
      const { place, modifiers } = wheelAt;
      act({ kind: 'wheel', ...place, ...notches, modifiers });
    }
  };
  const soon = () => {
    frame ||= requestAnimationFrame(flush);
  };
  const moveTo = (place: Place) => {
    position = place;
    soon();
  };

  /* ---- Mouse ---- */
  /** By the number of the button here, because on a Mac Ctrl makes the first one the second. */
  const pressed = new Map<number, { button: MouseButtonName; place: Place }>();
  const press = (
    index: number,
    button: MouseButtonName,
    place: Place,
    modifiers: KeyModifier[] = [],
  ) => {
    flush();
    pressed.set(index, { button, place });
    if (complete) {
      act({ kind: 'down', ...place, button, modifiers });
    }
  };
  const release = (index: number, place: Place) => {
    const held = pressed.get(index);
    if (held) {
      pressed.delete(index);
      flush();
      act({ kind: complete ? 'up' : 'click', ...place, button: held.button });
    }
  };
  const releaseAll = () => {
    for (const { button, place } of pressed.values()) {
      if (complete) {
        act({ kind: 'up', ...place, button });
      }
    }
    pressed.clear();
  };

  /* ---- Fingers ---- */
  const fingers = new Map<number, Place>();
  let touch: { start: Place; held: boolean; moved: boolean; timer: number } | null = null;
  let gesture: {
    start: Pair;
    last: Pair;
    /** Decided once the fingers have moved enough to tell. */
    means: 'pinch' | 'scroll' | null;
  } | null = null;
  const forgetTouch = () => {
    window.clearTimeout(touch?.timer);
    touch = null;
  };

  const fingerDown = (event: PointerEvent) => {
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    surface.setPointerCapture(event.pointerId);
    if (fingers.size === 2) {
      // Two fingers scroll. Whatever the first one had begun is over.
      forgetTouch();
      releaseAll();
      const pair = readPair(fingers);
      gesture = pair && { start: pair, last: pair, means: null };
      return;
    }
    if (fingers.size === 1 && placeAt(event)) {
      const current = {
        start: { x: event.clientX, y: event.clientY },
        held: false,
        moved: false,
        timer: window.setTimeout(() => {
          current.held = true;
        }, longPressMs),
      };
      touch = current;
    }
  };
  const fingerMove = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) {
      return;
    }
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pair = readPair(fingers);
    if (gesture && pair) {
      const { start, last } = gesture;
      gesture.means ??= meaningOf(start, pair);
      if (gesture.means === 'pinch') {
        options.pinch(pair, pair.apart / last.apart, pair.x - last.x, pair.y - last.y);
      } else if (gesture.means === 'scroll' && complete) {
        const place = placeAt({ clientX: pair.x, clientY: pair.y }, true);
        if (place) {
          // The page follows the fingers, however small it looks on this screen.
          const scale = scaleOf(video.getBoundingClientRect(), {
            width: video.videoWidth,
            height: video.videoHeight,
          });
          wheel.add({
            deltaX: (last.x - pair.x) / scale,
            deltaY: (last.y - pair.y) / scale,
            deltaMode: 0,
          });
          wheelAt = { place, modifiers: [] };
          soon();
        }
      }
      gesture.last = pair;
      return;
    }
    if (!touch) {
      return;
    }
    const { start } = touch;
    if (!touch.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < touchSlack) {
      return;
    }
    if (!touch.moved) {
      touch.moved = true;
      window.clearTimeout(touch.timer);
      const from = placeAt({ clientX: start.x, clientY: start.y }, true);
      if (touch.held && complete && from) {
        press(0, 'left', from); // Held first and then moved: drag.
      }
    }
    const place = placeAt(event, true);
    if (place) {
      moveTo(place);
    }
  };
  const fingerUp = (event: PointerEvent, cancelled: boolean) => {
    fingers.delete(event.pointerId);
    if (fingers.size < 2) {
      gesture = null;
    }
    const last = touch;
    forgetTouch();
    const place = placeAt(event, true);
    if (!last || !place) {
      releaseAll();
      return;
    }
    if (last.moved || cancelled) {
      release(0, place);
      return;
    }
    flush();
    act({ kind: 'click', ...place, button: last.held ? 'right' : 'left' });
  };

  on(surface, 'pointerdown', (event) => {
    event.preventDefault();
    if (event.pointerType === 'touch') {
      fingerDown(event);
      return;
    }
    field.focus({ preventScroll: true });
    const secondary = keyboards.here === 'mac' && event.ctrlKey && event.button === 0;
    const button = secondary ? 'right' : buttons[event.button];
    const place = placeAt(event);
    if (button && place) {
      surface.setPointerCapture(event.pointerId);
      press(event.button, button, place, secondary ? [] : modifiersThere(event, keyboards));
    }
  });
  on(surface, 'pointermove', (event) => {
    if (event.pointerType === 'touch') {
      fingerMove(event);
      return;
    }
    const place = placeAt(event, pressed.size > 0);
    if (place) {
      moveTo(place);
    }
  });
  on(surface, 'pointerup', (event) => {
    if (event.pointerType === 'touch') {
      fingerUp(event, false);
      return;
    }
    const place = placeAt(event, true);
    if (place) {
      release(event.button, place);
    }
  });
  on(surface, 'pointercancel', (event) => {
    if (event.pointerType === 'touch') {
      fingerUp(event, true);
    } else {
      releaseAll();
    }
  });
  on(surface, 'contextmenu', (event) => event.preventDefault());
  on(
    surface,
    'wheel',
    (event) => {
      event.preventDefault();
      const place = placeAt(event);
      if (place && complete) {
        wheel.add(event);
        wheelAt = { place, modifiers: modifiersThere(event, keyboards) };
        soon();
      }
    },
    { passive: false },
  );

  /* ---- Keyboard ---- */
  let composingText = false;
  let pasteTimer = 0;
  const reset = () => {
    field.value = filler;
    field.setSelectionRange(1, 1);
  };
  const write = (text: string) => {
    const clean = text.replaceAll(filler, '');
    if (!clean) {
      return;
    }
    if (complete) {
      act({ kind: 'text', text: clean });
      return;
    }
    for (const key of clean) {
      act({ kind: 'key', key: key === '\n' ? 'Enter' : key });
    }
  };
  const pressKey = (key: string, modifiers: KeyModifier[] = []) => {
    if (complete) {
      act({ kind: 'press', key, modifiers });
    } else if (modifiers.length === 0) {
      act({ kind: 'key', key });
    }
  };

  on(field, 'keydown', (event) => {
    const meaning = readKey(event, keyboards);
    switch (meaning.do) {
      case 'write':
        return; // The field turns it into text.
      case 'nothing':
        event.preventDefault();
        return;
      case 'let-go':
        event.preventDefault();
        options.letGo();
        return;
      case 'press':
        event.preventDefault();
        event.stopPropagation();
        flush();
        pressKey(meaning.key, meaning.modifiers);
        reset();
        return;
      case 'copy':
      case 'cut':
        event.preventDefault();
        options.copy(meaning.do === 'cut');
        return;
      case 'paste':
        if (!options.sharesClipboard()) {
          event.preventDefault();
          options.paste(null);
          return;
        }
        // The field's own paste brings the text without asking for permission.
        window.clearTimeout(pasteTimer);
        pasteTimer = window.setTimeout(() => options.paste(null), pasteAnswerMs);
    }
  });
  on(field, 'paste', (event) => {
    event.preventDefault();
    window.clearTimeout(pasteTimer);
    if (options.sharesClipboard()) {
      options.paste(event.clipboardData?.getData('text/plain') || null);
    }
  });
  on(field, 'drop', (event) => event.preventDefault());
  on(field, 'compositionstart', () => {
    composingText = true;
  });
  on(field, 'compositionend', (event) => {
    composingText = false;
    write(event.data);
    reset();
  });
  on(field, 'input', (event) => {
    const { inputType, isComposing } = event as InputEvent;
    if (isComposing || composingText) {
      return;
    }
    if (inputType === 'deleteContentBackward' || inputType === 'deleteWordBackward') {
      pressKey('Backspace');
    } else if (inputType === 'deleteContentForward') {
      pressKey('Delete');
    } else if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') {
      pressKey('Enter');
    } else {
      write(field.value);
    }
    reset();
  });
  on(field, 'blur', releaseAll);

  const touchAction = surface.style.touchAction;
  surface.style.touchAction = 'none';
  reset();
  return () => {
    listening.abort();
    cancelAnimationFrame(frame);
    window.clearTimeout(pasteTimer);
    forgetTouch();
    releaseAll();
    surface.style.touchAction = touchAction;
    field.value = '';
  };
}
