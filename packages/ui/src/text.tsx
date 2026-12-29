import { Fragment, type ReactNode } from 'react';

/**
 * The interface is written in Spanish, and each sentence is its own key. Any
 * other language is a dictionary from those sentences, and a missing one shows
 * the Spanish. The language is chosen before the first screen is drawn.
 */
export const languages = { es: 'Español', pt: 'Português', en: 'English' } as const;
export type Language = keyof typeof languages;
export type Texts = Readonly<Record<string, string>>;
/** What each language adds, brought only when somebody speaks it. */
export type Dictionaries = Readonly<
  Record<Exclude<Language, 'es'>, () => Promise<{ default: Texts }>>
>;
type Values = Readonly<Record<string, string | number>>;

const locales: Record<Language, string> = { es: 'es-ES', pt: 'pt-BR', en: 'en-GB' };
const memoryKey = 'lume-language';
const shared: Dictionaries = {
  pt: () => import('./texts/pt.json'),
  en: () => import('./texts/en.json'),
};

let current: Language = 'es';
let texts: Texts = {};

export const language = (): Language => current;
export const locale = (): string => locales[current];

const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && value in languages;

/** The one this person chose in this browser. */
export function chosenLanguage(): Language | null {
  try {
    const chosen = localStorage.getItem(memoryKey);
    return isLanguage(chosen) ? chosen : null;
  } catch {
    // Storage may be forbidden, for example inside another page.
    return null;
  }
}

/** The one the address asks for: `?lang=pt`. */
export function askedLanguage(): Language | null {
  const asked = new URLSearchParams(window.location.search).get('lang');
  return isLanguage(asked) ? asked : null;
}

/** The one asked for, the one chosen, or the first of the browser's that exists. */
export function preferredLanguage(): Language {
  return (
    askedLanguage() ??
    chosenLanguage() ??
    navigator.languages.map((tag) => tag.slice(0, 2).toLowerCase()).find(isLanguage) ??
    'es'
  );
}

/** Before the first screen, so that nothing changes language in front of anybody. */
export async function speak(next: Language, own: Dictionaries): Promise<void> {
  if (next === 'es') {
    return;
  }
  try {
    const [common, specific] = await Promise.all([shared[next](), own[next]()]);
    setTexts(next, { ...common.default, ...specific.default });
  } catch {
    // Without its dictionary the page is still of use, in Spanish.
  }
}

export function setTexts(next: Language, dictionary: Texts): void {
  current = next;
  texts = dictionary;
  document.documentElement.lang = locales[next];
}

/** Takes effect by loading the page again, so nothing stays half translated. */
export function chooseLanguage(next: Language): void {
  try {
    localStorage.setItem(memoryKey, next);
  } catch {
    // Then it lasts as long as this address.
  }
  const address = new URL(window.location.href);
  if (chosenLanguage() === next) {
    address.searchParams.delete('lang');
  } else {
    address.searchParams.set('lang', next);
  }
  window.history.replaceState(window.history.state, '', address);
  window.location.reload();
}

/** A sentence written where nothing is on screen yet. It goes through `t` when it is shown. */
export const later = (spanish: string): string => spanish;

/** `t('Sesión {code}', { code })` */
export function t(spanish: string, values?: Values): string {
  const text = texts[spanish] ?? spanish;
  return values
    ? text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole))
    : text;
}

/** The same with pieces that are more than text: a name in bold, a link. */
export function rich(spanish: string, parts: Readonly<Record<string, ReactNode>>): ReactNode {
  return t(spanish)
    .split(/(\{\w+\})/)
    .map((piece, index) => {
      const name = /^\{(\w+)\}$/.exec(piece)?.[1];
      return <Fragment key={index}>{name && name in parts ? parts[name] : piece}</Fragment>;
    });
}

/* -------------------------------------------------------------------------- */
/*  Numbers and moments                                                        */
/* -------------------------------------------------------------------------- */

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  const step = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
  const amount = bytes / 1024 ** step;
  const digits = step === 0 || amount >= 100 ? 0 : 1;
  const number = new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(amount);
  return `${number} ${units[step]}`;
}

/** `3:07`, or `1:03:07` from an hour on. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(total % 60)}`
    : `${minutes}:${pad(total % 60)}`;
}

export function formatTime(at: number | string): string {
  return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(
    new Date(at),
  );
}

export function formatDate(at: number | string): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(at),
  );
}
