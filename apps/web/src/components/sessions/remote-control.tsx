import { type ManualInput } from '@lume/protocol';
import { Keyboard } from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

const specialKeys = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
]);

function picturePoint(video: HTMLVideoElement, clientX: number, clientY: number) {
  const box = video.getBoundingClientRect();
  if (!video.videoWidth || !video.videoHeight || !box.width || !box.height) {
    return null;
  }
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  const x = (clientX - box.left - (box.width - width) / 2) / width;
  const y = (clientY - box.top - (box.height - height) / 2) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

// A character before the caret lets an iOS keyboard delete even after the last key was sent.
const caretMarker = '\u200b';
function clearInput(input: HTMLTextAreaElement) {
  input.value = caretMarker;
  input.setSelectionRange(1, 1);
}

export function RemoteControl({
  videoRef,
  sendInput,
  onStop,
}: {
  videoRef: RefObject<HTMLVideoElement>;
  sendInput: (input: ManualInput) => void;
  onStop: () => void;
}) {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const keyboardButton = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    let touch: { id: number; x: number; y: number; moved: boolean } | null = null;
    let mouseButton: number | null = null;
    const touchAction = video.style.touchAction;
    video.style.touchAction = 'none';
    function down(e: PointerEvent) {
      if (!video) {
        return;
      }
      if (e.pointerType === 'mouse') {
        mouseButton = picturePoint(video, e.clientX, e.clientY) ? e.button : null;
        return;
      }
      if (!e.isPrimary || touch) {
        touch = null;
        return;
      }
      if (!picturePoint(video, e.clientX, e.clientY)) {
        return;
      }
      touch = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      video.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
    function move(e: PointerEvent) {
      if (!video) {
        return;
      }
      if (e.pointerType !== 'mouse') {
        if (!touch || touch.id !== e.pointerId) {
          return;
        }
        touch.moved ||= Math.hypot(e.clientX - touch.x, e.clientY - touch.y) >= 6;
        if (!touch.moved) {
          return;
        }
      }
      const point = picturePoint(video, e.clientX, e.clientY);
      if (point) {
        sendInput({ kind: 'move', ...point });
      }
    }
    function up(e: PointerEvent) {
      if (!video) {
        return;
      }
      const point = picturePoint(video, e.clientX, e.clientY);
      if (e.pointerType !== 'mouse') {
        if (!touch || touch.id !== e.pointerId) {
          return;
        }
        const moved = touch.moved || Math.hypot(e.clientX - touch.x, e.clientY - touch.y) >= 6;
        touch = null;
        if (!point) {
          return;
        }
        if (moved) {
          sendInput({ kind: 'move', ...point });
          return;
        }
      } else {
        const startedHere = mouseButton === e.button;
        mouseButton = null;
        if (!startedHere || (e.button !== 0 && e.button !== 1)) {
          return;
        }
      }
      if (!point) {
        return;
      }
      video.focus({ preventScroll: true });
      sendInput({ kind: 'click', ...point, button: e.button === 1 ? 'middle' : 'left' });
    }
    function cancel(e: PointerEvent) {
      if (e.pointerType === 'mouse') {
        mouseButton = null;
      }
      if (touch?.id === e.pointerId) {
        touch = null;
      }
    }
    function context(e: MouseEvent) {
      if (!video) {
        return;
      }
      e.preventDefault();
      if (e.button !== 2 || ('pointerType' in e && e.pointerType === 'touch')) {
        return;
      }
      const point = picturePoint(video, e.clientX, e.clientY);
      if (point) {
        sendInput({ kind: 'click', ...point, button: 'right' });
      }
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onStop();
      } else if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.isComposing &&
        (specialKeys.has(e.key) || [...e.key].length === 1)
      ) {
        e.preventDefault();
        sendInput({ kind: 'key', key: e.key });
      }
    }
    video.addEventListener('pointerdown', down);
    video.addEventListener('pointermove', move);
    video.addEventListener('pointerup', up);
    video.addEventListener('pointercancel', cancel);
    video.addEventListener('lostpointercapture', cancel);
    video.addEventListener('contextmenu', context);
    video.addEventListener('keydown', key);
    return () => {
      if (touch && video.hasPointerCapture(touch.id)) {
        video.releasePointerCapture(touch.id);
      }
      video.style.touchAction = touchAction;
      video.removeEventListener('pointerdown', down);
      video.removeEventListener('pointermove', move);
      video.removeEventListener('pointerup', up);
      video.removeEventListener('pointercancel', cancel);
      video.removeEventListener('lostpointercapture', cancel);
      video.removeEventListener('contextmenu', context);
      video.removeEventListener('keydown', key);
    };
  }, [videoRef, sendInput, onStop]);

  function keyboard() {
    if (keyboardOpen) {
      setKeyboardOpen(false);
      keyboardButton.current?.focus();
      return;
    }
    // Mobile Safari opens its keyboard only when focus is requested in this user gesture.
    flushSync(() => setKeyboardOpen(true));
    if (field.current) {
      field.current.focus();
      clearInput(field.current);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm">
        Toca la imagen para hacer clic. Desliza un dedo para mover el puntero.
      </p>
      <button
        type="button"
        className="action-secondary"
        ref={keyboardButton}
        aria-expanded={keyboardOpen}
        onClick={keyboard}
      >
        <Keyboard size={17} aria-hidden />
        {keyboardOpen ? 'Cerrar teclado' : 'Teclado'}
      </button>
      {keyboardOpen && (
        <div className="grid gap-1 text-sm">
          <label htmlFor="remote-key-input">Teclado remoto</label>
          <textarea
            id="remote-key-input"
            ref={field}
            rows={1}
            className="field text-base"
            aria-describedby="remote-key-help"
            inputMode="text"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            defaultValue={caretMarker}
            onPaste={(e) => e.preventDefault()}
            onDrop={(e) => e.preventDefault()}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              if ([...e.data].length === 1) {
                sendInput({ kind: 'key', key: e.data });
              }
              clearInput(e.currentTarget);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onStop();
              } else if (
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                specialKeys.has(e.key) &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                sendInput({ kind: 'key', key: e.key });
                clearInput(e.currentTarget);
              }
            }}
            onInput={(e) => {
              const event = e.nativeEvent as InputEvent;
              if (event.isComposing || composing.current) {
                return;
              }
              let key: string | null = null;
              if (event.inputType === 'insertText' && event.data && [...event.data].length === 1) {
                key = event.data;
              }
              if (event.inputType === 'deleteContentBackward') {
                key = 'Backspace';
              }
              if (event.inputType === 'deleteContentForward') {
                key = 'Delete';
              }
              if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') {
                key = 'Enter';
              }
              if (key) {
                sendInput({ kind: 'key', key });
              }
              clearInput(e.currentTarget);
            }}
          />
          <span id="remote-key-help" className="text-xs text-ink-secondary">
            Cada tecla se envía al campo seleccionado en el ordenador.
          </span>
        </div>
      )}
    </div>
  );
}
