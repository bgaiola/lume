import { t } from '@lume/ui';
import { Loader2 } from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { keepDrawing } from './keep-drawing';
import { lettingGo, type Keyboards } from './keyboard';
import { placeInPicture, type Place } from './picture';
import { listenToTechnician, readPair, type RemoteInputOptions } from './remote-input';
import { actualSizeZoom, edgePan, panBy, wholePicture, zoomAt, type View } from './view';

export interface StageHandle {
  video: HTMLVideoElement | null;
  /** Send the keyboard to the customer's computer. */
  takeKeyboard: () => void;
}

export interface StageControl extends Pick<
  RemoteInputOptions,
  'complete' | 'act' | 'copy' | 'paste' | 'sharesClipboard'
> {
  keyboards: Keyboards;
}

/** `custom`: where the technician's fingers have left it. */
export type PictureSize = 'whole' | 'actual' | 'custom';

interface StageProps {
  stream: MediaStream | null;
  /** New pictures come in, drawn or not. */
  arriving: boolean;
  /** False while the shared window or monitor cannot be seen. */
  visible: boolean;
  /** The last picture stays, dimmed, while the connection comes back. */
  stale: boolean;
  /** Null while the technician may only look. */
  control: StageControl | null;
  /** The customer is being asked something. Until they answer, only they use their computer. */
  asking: boolean;
  view: PictureSize;
  onViewChange: (view: PictureSize) => void;
  /** Shows the customer where to look. Null when it would not be seen. */
  onPoint: ((place: Place | null) => void) | null;
  /** The first picture has been drawn, or there is none any more. */
  onPicture: (shown: boolean) => void;
  /** Who the keyboard is writing to. */
  peer: string;
  children?: ReactNode;
}

/** The customer's screen, and everything that can be done on it with hands. */
export const Stage = forwardRef<StageHandle, StageProps>(function Stage(
  {
    stream,
    arriving,
    visible,
    stale,
    control,
    asking,
    view: wanted,
    onViewChange,
    onPoint,
    onPicture,
    peer,
    children,
  },
  handle,
) {
  const surface = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [keyboardThere, setKeyboardThere] = useState(false);
  const [view, setView] = useState<View>(wholePicture);
  const latest = useRef(view);
  const look = useCallback((next: View) => {
    latest.current = next;
    setView(next);
  }, []);
  const changed = useRef({ onViewChange, onPicture, onPoint });
  changed.current = { onViewChange, onPicture, onPoint };

  useImperativeHandle(handle, () => ({
    video: video.current,
    takeKeyboard: () => field.current?.focus({ preventScroll: true }),
  }));

  /* ---- The picture ---- */
  useEffect(() => {
    const element = video.current;
    if (!element || !stream || element.srcObject === stream) {
      // Without a new one, the last frame stays on the element for the wait.
      return;
    }
    let alive = true;
    setDrawn(false);
    setBlocked(false);
    element.srcObject = stream;
    const show = () => {
      if (alive) {
        setDrawn(true);
      }
    };
    if (typeof element.requestVideoFrameCallback === 'function') {
      element.requestVideoFrameCallback(show);
    } else {
      element.addEventListener('playing', show, { once: true });
    }
    void element.play().catch(() => {
      if (alive) {
        setBlocked(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [stream]);

  const coming = useRef(arriving);
  coming.current = arriving;
  useEffect(
    () => (video.current && stream ? keepDrawing(video.current, () => coming.current) : undefined),
    [stream],
  );

  const shown = drawn && (stream !== null || stale);
  useEffect(() => {
    changed.current.onPicture(shown);
  }, [shown]);
  useEffect(() => {
    if (!stream && !stale) {
      // Nothing of the customer's screen remains here once they stop showing it.
      setDrawn(false);
      if (video.current) {
        video.current.srcObject = null;
      }
    }
  }, [stream, stale]);

  /* ---- Closer and further ---- */
  useEffect(() => {
    const [element, box] = [video.current, surface.current];
    if (wanted === 'whole' || !element || !box) {
      look(wholePicture);
      return;
    }
    // The window and the customer's screen can both change size afterwards.
    const place = () => {
      const area = box.getBoundingClientRect();
      const { zoom } = latest.current;
      const right =
        wanted === 'actual'
          ? actualSizeZoom(
              area,
              { width: element.videoWidth, height: element.videoHeight },
              window.devicePixelRatio,
            )
          : zoom;
      const center = { x: area.width / 2, y: area.height / 2 };
      look(zoomAt(latest.current, area, center, right / zoom));
    };
    place();
    const sizes = new ResizeObserver(place);
    sizes.observe(box);
    element.addEventListener('resize', place);
    return () => {
      sizes.disconnect();
      element.removeEventListener('resize', place);
    };
  }, [wanted, look]);
  const pinch = useCallback(
    (center: Place, factor: number, dx: number, dy: number) => {
      const box = surface.current?.getBoundingClientRect();
      if (!box) {
        return;
      }
      const at = { x: center.x - box.left, y: center.y - box.top };
      const next = panBy(zoomAt(latest.current, box, at, factor), box, dx, dy);
      look(next);
      if (factor !== 1) {
        changed.current.onViewChange(next.zoom === 1 ? 'whole' : 'custom');
      }
    },
    [look],
  );

  /* ---- Control ---- */
  const active = control !== null && shown && visible && !stale;
  const current = useRef(control);
  current.current = control;
  const there = control?.keyboards.there;
  const complete = control?.complete;
  useEffect(() => {
    const [area, picture, keys] = [surface.current, video.current, field.current];
    const { current: options } = current;
    if (!active || !area || !picture || !keys || !options) {
      return;
    }
    return listenToTechnician({
      surface: area,
      video: picture,
      field: keys,
      keyboards: options.keyboards,
      complete: options.complete,
      act: (input) => current.current?.act(input),
      copy: (cut) => current.current?.copy(cut),
      paste: (text) => current.current?.paste(text),
      sharesClipboard: () => current.current?.sharesClipboard() ?? false,
      letGo: () => keys.blur(),
      pinch,
    });
  }, [active, there, complete, pinch]);

  // With the picture enlarged, reaching an edge brings in what is beyond it.
  const enlarged = view.zoom > 1;
  useEffect(() => {
    const area = surface.current;
    if (!area || !active || !enlarged) {
      return;
    }
    let step = { dx: 0, dy: 0 };
    const move = (event: PointerEvent) => {
      const box = area.getBoundingClientRect();
      step =
        event.pointerType === 'mouse'
          ? edgePan(box, { x: event.clientX - box.left, y: event.clientY - box.top })
          : { dx: 0, dy: 0 };
    };
    const rest = () => {
      step = { dx: 0, dy: 0 };
    };
    const timer = setInterval(() => {
      if (step.dx || step.dy) {
        look(panBy(latest.current, area.getBoundingClientRect(), step.dx, step.dy));
      }
    }, 16);
    area.addEventListener('pointermove', move);
    area.addEventListener('pointerleave', rest);
    return () => {
      clearInterval(timer);
      area.removeEventListener('pointermove', move);
      area.removeEventListener('pointerleave', rest);
    };
  }, [active, enlarged, look]);

  /* ---- Only looking ---- */
  useEffect(() => {
    const area = surface.current;
    if (!area || active || !shown) {
      return;
    }
    return listenToViewer(area, pinch, (event) => {
      const element = video.current;
      if (element) {
        changed.current.onPoint?.(
          event &&
            placeInPicture(
              element.getBoundingClientRect(),
              { width: element.videoWidth, height: element.videoHeight },
              { x: event.clientX, y: event.clientY },
            ),
        );
      }
    });
  }, [active, shown, pinch]);

  return (
    <section
      className="stage"
      aria-label={t('Pantalla del cliente')}
      data-control={active || undefined}
    >
      <div ref={surface} className="stage-surface">
        <video
          ref={video}
          autoPlay
          playsInline
          muted
          aria-label={t('Pantalla compartida')}
          data-shown={(shown && visible) || undefined}
          data-stale={stale || undefined}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
        />
        <textarea
          ref={field}
          className="stage-keyboard"
          aria-label={t('Teclado del equipo de {peer}', { peer })}
          tabIndex={active ? 0 : -1}
          readOnly={!active}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onFocus={() => setKeyboardThere(true)}
          onBlur={() => setKeyboardThere(false)}
        />
      </div>
      {active && (
        <p className="stage-keyboard-note" data-on={(keyboardThere && !asking) || undefined}>
          {asking
            ? t('El control espera a que {peer} responda.', { peer })
            : keyboardThere
              ? t('El teclado escribe en el equipo de {peer}. {keys} para soltarlo.', {
                  peer,
                  keys: lettingGo(),
                })
              : t('Haz clic en la imagen para escribir en el equipo de {peer}.', { peer })}
        </p>
      )}
      {blocked && !drawn && stream && (
        <div className="stage-cover">
          <button
            type="button"
            className="action-primary"
            onClick={() =>
              void video.current
                ?.play()
                .then(() => setBlocked(false))
                .catch(() => undefined)
            }
          >
            {t('Ver pantalla')}
          </button>
        </div>
      )}
      {children}
    </section>
  );
});

/** Moving around the picture, and pointing at it, without touching anything on the other side. */
function listenToViewer(
  surface: HTMLElement,
  pinch: (center: Place, factor: number, dx: number, dy: number) => void,
  point: (event: PointerEvent | null) => void,
): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  const fingers = new Map<number, Place>();
  let last = readPair(fingers);
  surface.addEventListener(
    'pointerdown',
    (event) => {
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      surface.setPointerCapture(event.pointerId);
      last = readPair(fingers);
      if (fingers.size === 1) {
        point(event);
      }
    },
    { signal },
  );
  surface.addEventListener(
    'pointermove',
    (event) => {
      const before = fingers.get(event.pointerId);
      if (!before) {
        if (event.pointerType === 'mouse') {
          point(event);
        }
        return;
      }
      const now = { x: event.clientX, y: event.clientY };
      fingers.set(event.pointerId, now);
      const pair = readPair(fingers);
      if (pair && last) {
        pinch(pair, pair.apart / last.apart, pair.x - last.x, pair.y - last.y);
      } else if (fingers.size === 1) {
        point(event);
        pinch(now, 1, now.x - before.x, now.y - before.y);
      }
      last = pair;
    },
    { signal },
  );
  const lift = (event: PointerEvent) => {
    fingers.delete(event.pointerId);
    last = readPair(fingers);
    if (fingers.size === 0 && event.pointerType !== 'mouse') {
      point(null);
    }
  };
  surface.addEventListener('pointerup', lift, { signal });
  surface.addEventListener('pointercancel', lift, { signal });
  surface.addEventListener('pointerleave', () => point(null), { signal });
  surface.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      pinch({ x: event.clientX, y: event.clientY }, Math.exp(-event.deltaY / 400), 0, 0);
    },
    { signal, passive: false },
  );
  surface.addEventListener(
    'dblclick',
    (event) => pinch({ x: event.clientX, y: event.clientY }, 2, 0, 0),
    { signal },
  );
  const touchAction = surface.style.touchAction;
  surface.style.touchAction = 'none';
  return () => {
    listening.abort();
    surface.style.touchAction = touchAction;
    point(null);
  };
}

/** Something to read in the middle of the stage. */
export function StageCover({
  title,
  detail,
  busy = false,
  children,
}: {
  title: string;
  detail?: string;
  busy?: boolean;
  children?: ReactNode;
}): JSX.Element {
  return (
    <div className="stage-cover">
      {busy && <Loader2 className="animate-spin" size={22} aria-hidden />}
      <p className="text-lg font-semibold" role="status">
        {title}
      </p>
      {detail && <p className="max-w-md">{detail}</p>}
      {children}
    </div>
  );
}
