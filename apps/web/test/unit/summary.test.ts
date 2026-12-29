import { setTexts } from '@lume/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { draftSummary, placeDraft, summaryWriter } from '../../src/room/summary';

beforeEach(() => {
  vi.stubGlobal('document', { documentElement: {} });
});
afterEach(() => {
  setTexts('es', {});
  vi.unstubAllGlobals();
});

const never = new AbortController().signal;
const asked = { signal: never, onProgress: () => undefined };

it('asks the model of the browser for the language on screen', async () => {
  setTexts('en', {});
  const destroy = vi.fn();
  const create = vi.fn().mockResolvedValue({ summarize: async () => '* All good', destroy });
  const availability = vi.fn().mockResolvedValue('available');
  vi.stubGlobal('Summarizer', { availability, create });
  const inEnglish = { expectedInputLanguages: ['en'], outputLanguage: 'en' };

  expect(await summaryWriter()).toBe('model');
  expect(availability).toHaveBeenCalledWith(expect.objectContaining(inEnglish));
  expect(await draftSummary('It would not print.', 'model', asked)).toBe('* All good');
  expect(create).toHaveBeenCalledWith(expect.objectContaining(inEnglish));
  expect(destroy).toHaveBeenCalledOnce();
});

it('picks phrases when the browser has no model for that language', async () => {
  setTexts('pt', {});
  const unavailable = vi.fn().mockResolvedValue('unavailable');
  vi.stubGlobal('Summarizer', { availability: unavailable, create: vi.fn() });
  expect(await summaryWriter()).toBe('phrases');

  // Some versions refuse to answer about a language they do not know.
  unavailable.mockRejectedValue(new Error('NotSupportedError'));
  expect(await summaryWriter()).toBe('phrases');

  vi.stubGlobal('Summarizer', undefined);
  expect(await summaryWriter()).toBe('phrases');
  expect(await draftSummary('Não imprimia.', 'phrases', asked)).toBe('• Não imprimia.');
});

it('puts the draft under what somebody has written, and never over it', () => {
  const place = (summary: string, before: string, draft: string, limit = 4_000) =>
    placeDraft(summary, { before, draft, limit });
  const first = place('', '', '• Cable cambiado.');
  expect(first).toEqual({ summary: '• Cable cambiado.', placed: '• Cable cambiado.' });
  // Asked again, the new one takes the place of the old one.
  expect(place(first.summary, first.placed, '• Cable nuevo.').summary).toBe('• Cable nuevo.');

  const under = place('Avisar a compras.  ', '', '• Cable cambiado.');
  expect(under.summary).toBe('Avisar a compras.\n\n• Cable cambiado.');
  expect(place(under.summary, under.placed, '• Cable nuevo.').summary).toBe(
    'Avisar a compras.\n\n• Cable nuevo.',
  );
  // Once corrected by hand, the draft is theirs too.
  expect(place('• Cable cambiado ayer.', '• Cable cambiado.', '• Cable nuevo.').summary).toBe(
    '• Cable cambiado ayer.\n\n• Cable nuevo.',
  );
  expect(place('x'.repeat(95), '', 'una frase larga', 100).summary).toBe(
    `${'x'.repeat(95)}\n\nuna`,
  );
  expect(place('x'.repeat(100), '', 'una frase', 100).summary).toBe('x'.repeat(100));
});
