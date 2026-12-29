import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatBytes, formatClock, preferredLanguage, rich, setTexts, t } from '../src/text';

beforeEach(() => vi.stubGlobal('document', { documentElement: {} }));
afterEach(() => {
  setTexts('es', {});
  vi.unstubAllGlobals();
});

describe('the texts on screen', () => {
  it('puts each value in its place, and leaves alone what it does not know', () => {
    expect(t('Sesión {code} de {who}', { code: 'ABC23' })).toBe('Sesión ABC23 de {who}');
    expect(t('Nada que cambiar')).toBe('Nada que cambiar');
  });

  it('uses the dictionary, and Spanish for what it lacks', () => {
    setTexts('pt', { 'Hola, {name}': 'Olá, {name}' });
    expect(t('Hola, {name}', { name: 'Ana' })).toBe('Olá, Ana');
    expect(t('Salir')).toBe('Salir');
  });

  it('keeps a piece that is more than text as it is', () => {
    const pieces = rich('Te atiende {who}.', { who: <strong>Ana</strong> }) as ReactElement[];
    const inside = pieces.map((piece) => (piece.props as { children: ReactNode }).children);
    expect(inside[0]).toBe('Te atiende ');
    expect(isValidElement(inside[1])).toBe(true);
    expect(inside[2]).toBe('.');
  });

  it('starts in the first language of the browser that exists', () => {
    vi.stubGlobal('navigator', { languages: ['fr-FR', 'es-ES'] });
    expect(preferredLanguage()).toBe('es');
    vi.stubGlobal('navigator', { languages: [] });
    expect(preferredLanguage()).toBe('es');
  });
});

describe('sizes and times', () => {
  it('says a size the way people do', () => {
    expect([0, 900, 1536, 150 * 1024, 5.25 * 1024 ** 2, 1024 ** 3].map(formatBytes)).toEqual([
      '0 B',
      '900 B',
      '1,5 KB',
      '150 KB',
      '5,3 MB',
      '1 GB',
    ]);
  });

  it('counts hours only when there are any', () => {
    expect([-3, 7.9, 187, 3787].map(formatClock)).toEqual(['0:00', '0:07', '3:07', '1:03:07']);
  });
});
