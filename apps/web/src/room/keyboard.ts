import { namedKeys, type KeyModifier } from '@lume/protocol';
import { t } from '@lume/ui';

export interface HeldKeys {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** The part of a keyboard event that matters here. */
export interface KeyStroke extends HeldKeys {
  key: string;
  isComposing: boolean;
  getModifierState(key: string): boolean;
}

/** The technician is on a Mac, whose keys have other names. */
export const onMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** What gives the technician their own keyboard back. */
export const lettingGo = (): string =>
  onMac ? t('Control + Opción + Mayús') : t('Ctrl + Alt + Mayús');

export interface Keyboards {
  /** The technician is on a Mac. */
  here: 'mac' | 'other';
  /** The customer is on a Mac. */
  there: 'mac' | 'other';
}

export type KeyMeaning =
  /** Part of something longer, or nothing at all. */
  | { do: 'nothing' }
  /** Ordinary writing. It arrives as text, with its accents already composed. */
  | { do: 'write' }
  | { do: 'press'; key: string; modifiers: KeyModifier[] }
  | { do: 'copy' | 'cut' | 'paste' }
  /** Ctrl, Alt and Shift together give the keyboard and the mouse back. */
  | { do: 'let-go' };

const named = new Set<string>(namedKeys);
const modifierKeys = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
  'Hyper',
  'Super',
]);
const composing = new Set(['Dead', 'Process', 'Unidentified', 'Compose']);
const clipboardKeys: Readonly<Record<string, 'copy' | 'cut' | 'paste'>> = {
  c: 'copy',
  x: 'cut',
  v: 'paste',
};

/** The key each system uses for its shortcuts takes the place of the other's. */
export function modifiersThere(stroke: HeldKeys, { here, there }: Keyboards): KeyModifier[] {
  const main = here === 'mac' ? stroke.metaKey : stroke.ctrlKey;
  const second = here === 'mac' ? stroke.ctrlKey : stroke.metaKey;
  const mainThere: KeyModifier = there === 'mac' ? 'meta' : 'control';
  const secondThere: KeyModifier = there === 'mac' ? 'control' : 'meta';
  return [
    ...(main ? [mainThere] : []),
    ...(second ? [secondThere] : []),
    ...(stroke.altKey ? (['alt'] as const) : []),
    ...(stroke.shiftKey ? (['shift'] as const) : []),
  ];
}

export function readKey(stroke: KeyStroke, keyboards: Keyboards): KeyMeaning {
  const { key, ctrlKey, altKey, shiftKey, metaKey } = stroke;
  // On many keyboards AltGr looks like Ctrl and Alt together, and it only writes.
  const altGraph = stroke.getModifierState('AltGraph');
  if (stroke.isComposing || composing.has(key)) {
    return { do: 'write' };
  }
  if (modifierKeys.has(key)) {
    return ctrlKey && altKey && shiftKey && !altGraph ? { do: 'let-go' } : { do: 'nothing' };
  }
  const modifiers = altGraph ? [] : modifiersThere(stroke, keyboards);
  if (named.has(key)) {
    return { do: 'press', key, modifiers };
  }
  if ([...key].length !== 1) {
    return { do: 'nothing' };
  }
  // Option writes characters on a Mac. Elsewhere Alt opens menus.
  const shortcut = ctrlKey || metaKey || (altKey && keyboards.here === 'other');
  if (altGraph || !shortcut) {
    return { do: 'write' };
  }
  const main = keyboards.here === 'mac' ? metaKey : ctrlKey;
  const clipboard = clipboardKeys[key.toLowerCase()];
  if (main && clipboard && modifiers.length === 1) {
    return { do: clipboard };
  }
  return { do: 'press', key: key.toLowerCase(), modifiers };
}

export interface SpecialKey {
  label: string;
  /** How it reads on that computer's keyboard. */
  hint: string;
  key: string;
  modifiers?: KeyModifier[];
}

/**
 * What a browser cannot capture, or a phone does not have. The ones the system
 * takes for itself lead out of a shared window, so they are only for somebody
 * who shares the whole monitor.
 */
export function specialKeys(
  there: 'windows' | 'macos' | 'linux',
  wholeMonitor: boolean,
): SpecialKey[] {
  const common: SpecialKey[] = [
    { label: t('Escape'), hint: 'Esc', key: 'Escape' },
    { label: t('Tabulador'), hint: 'Tab', key: 'Tab' },
    { label: t('Suprimir'), hint: t('Supr'), key: 'Delete' },
  ];
  if (there === 'macos') {
    const system: SpecialKey[] = [
      { label: t('Cambiar de aplicación'), hint: '⌘ Tab', key: 'Tab', modifiers: ['meta'] },
      { label: t('Buscar con Spotlight'), hint: t('⌘ Espacio'), key: ' ', modifiers: ['meta'] },
      { label: t('Forzar salida'), hint: '⌥ ⌘ Esc', key: 'Escape', modifiers: ['meta', 'alt'] },
    ];
    return [
      ...(wholeMonitor ? system : []),
      { label: t('Cerrar ventana'), hint: '⌘ W', key: 'w', modifiers: ['meta'] },
      { label: t('Salir de la aplicación'), hint: '⌘ Q', key: 'q', modifiers: ['meta'] },
      ...common,
    ];
  }
  const tab: SpecialKey = {
    label: t('Cerrar pestaña'),
    hint: 'Ctrl + W',
    key: 'w',
    modifiers: ['control'],
  };
  if (!wholeMonitor) {
    return [tab, ...common];
  }
  const system: SpecialKey[] = [
    { label: t('Cambiar de ventana'), hint: 'Alt + Tab', key: 'Tab', modifiers: ['alt'] },
    { label: t('Menú de inicio'), hint: there === 'windows' ? 'Windows' : t('Súper'), key: 'Meta' },
    { label: t('Cerrar ventana'), hint: 'Alt + F4', key: 'F4', modifiers: ['alt'] },
    tab,
  ];
  if (there === 'linux') {
    return [...system, ...common];
  }
  return [
    ...system,
    {
      label: t('Administrador de tareas'),
      hint: t('Ctrl + Mayús + Esc'),
      key: 'Escape',
      modifiers: ['control', 'shift'],
    },
    { label: t('Ejecutar'), hint: 'Windows + R', key: 'r', modifiers: ['meta'] },
    { label: t('Explorador de archivos'), hint: 'Windows + E', key: 'e', modifiers: ['meta'] },
    { label: t('Configuración'), hint: 'Windows + I', key: 'i', modifiers: ['meta'] },
    ...common,
  ];
}
