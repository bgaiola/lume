import { ChevronDown } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

export interface MenuItem {
  label: string;
  /** On the right, such as the keys it stands for. */
  hint?: string;
  checked?: boolean;
  onSelect: () => void;
}

const gap = 4;
const margin = 8;
/** Until it is known how big it is. Something with `visibility: hidden` cannot take the focus. */
const unplaced: CSSProperties = { opacity: 0 };

/** A button that opens a short list of actions. */
export function Menu({
  label,
  icon,
  items,
  kept,
  className = 'tool',
}: {
  label: string;
  icon?: ReactNode;
  items: readonly MenuItem[];
  /** When its name gives way in a narrow window. See `Tool`. */
  kept?: string;
  className?: string;
}): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(unplaced);

  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) {
      button.current?.focus();
    }
  };

  useEffect(() => {
    const anchor = button.current?.getBoundingClientRect();
    const box = list.current?.getBoundingClientRect();
    if (!open || !anchor || !box) {
      return;
    }
    // Below the button, or above when there is no room, and always inside the window.
    const below = anchor.bottom + gap + box.height + margin <= window.innerHeight;
    setPlace({
      top: Math.max(margin, below ? anchor.bottom + gap : anchor.top - gap - box.height),
      left: Math.max(margin, Math.min(anchor.left, window.innerWidth - box.width - margin)),
    });
    list.current?.querySelector<HTMLElement>('[role^=menuitem]')?.focus({ preventScroll: true });
    const outside = ({ target }: Event) => {
      if (
        !(target instanceof Node && list.current?.contains(target)) &&
        !(target instanceof Node && button.current?.contains(target))
      ) {
        setOpen(false);
      }
    };
    const away = () => setOpen(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', away);
      setPlace(unplaced);
    };
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    const options = [...(list.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])];
    const current = options.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (current + 1) % options.length,
      ArrowUp: (current - 1 + options.length) % options.length,
      Home: 0,
      End: options.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      options[next]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(false);
    }
  };

  const choosable = items.some(({ checked }) => checked !== undefined);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        title={label}
        data-kept={kept}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        {icon}
        <span>{label}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          className="menu"
          style={place}
          onKeyDown={onKeyDown}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role={choosable ? 'menuitemradio' : 'menuitem'}
              aria-checked={choosable ? Boolean(item.checked) : undefined}
              tabIndex={-1}
              onClick={() => {
                close(true);
                item.onSelect();
              }}
            >
              <span>{item.label}</span>
              {item.hint && <kbd>{item.hint}</kbd>}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
