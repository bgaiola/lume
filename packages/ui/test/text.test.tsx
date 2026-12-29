import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  formatBytes,
  formatClock,
  preferredLanguage,
  rich,
  setTexts,
  someone,
  someTechnician,
  t,
} from '../src/text';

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

  it('calls a customer without a name in a way that fits each sentence', () => {
    const say = (text: string, peer = someone()) => t(text, { peer });
    expect(say('{peer} ha salido.')).toBe('El cliente ha salido.');
    expect(say('Hasta 1 GB. {peer} decide.')).toBe('Hasta 1 GB. El cliente decide.');
    expect(say('Conectando con {peer}…')).toBe('Conectando con el cliente…');
    expect(say('Escribe a {peer}')).toBe('Escribe al cliente');
    expect(say('El equipo de {peer}.')).toBe('El equipo del cliente.');
    expect(say('La compañía {peer}')).toBe('La compañía el cliente');
    // A name is written as it is.
    expect(say('El equipo de {peer}.', 'El Olivo')).toBe('El equipo de El Olivo.');
    expect(say('{peer} ha salido.', 'marta')).toBe('marta ha salido.');

    setTexts('pt', {
      'el cliente': 'o cliente',
      'El equipo de {peer}.': 'O computador de {peer}.',
      'Escribe a {peer}': 'Escreva para {peer}',
    });
    expect(say('El equipo de {peer}.')).toBe('O computador do cliente.');
    expect(say('Escribe a {peer}')).toBe('Escreva para o cliente');
  });

  it('calls a technician whose name is not known yet the same way', () => {
    const say = (text: string) => t(text, { technician: someTechnician() });
    expect(say('{technician} te está hablando.')).toBe('Tu técnico te está hablando.');
    expect(say('Conectado con {technician}')).toBe('Conectado con tu técnico');
  });

  it('keeps a piece that is more than text as it is', () => {
    const pieces = rich('Te atiende {who}.', { who: <strong>Ana</strong> }) as ReactElement[];
    const inside = pieces.map((piece) => (piece.props as { children: ReactNode }).children);
    expect(inside[0]).toBe('Te atiende ');
    expect(isValidElement(inside[1])).toBe(true);
    expect(inside[2]).toBe('.');
  });

  it('speaks the language of the address, the one chosen, or the first of the browser that exists', () => {
    const open = (search: string, chosen: string | null, browser: string[]) => {
      vi.stubGlobal('window', { location: { search } });
      vi.stubGlobal('localStorage', { getItem: () => chosen });
      vi.stubGlobal('navigator', { languages: browser });
      return preferredLanguage();
    };
    expect(open('?code=ABC23&lang=pt', 'en', ['es-ES'])).toBe('pt');
    expect(open('?lang=fr', 'en', ['es-ES'])).toBe('en');
    expect(open('', 'constructor', ['fr-FR', 'en-US', 'es-ES'])).toBe('en');
    expect(open('', null, ['fr-FR'])).toBe('es');
    expect(open('', null, [])).toBe('es');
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
