import { setTexts } from '@lume/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { draftSummary, placeDraft, summaryWriter } from '../../src/room/summary';

beforeEach(() => {
  vi.stubGlobal('document', { documentElement: {} });
});
afterEach(() => {
  setTexts('es', {});
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const never = new AbortController().signal;

it('asks the model of the browser for the language on screen', async () => {
  setTexts('en', {});
  const destroy = vi.fn();
  const create = vi.fn().mockResolvedValue({ summarize: async () => '* All good', destroy });
  const availability = vi.fn().mockResolvedValue('available');
  vi.stubGlobal('Summarizer', { availability, create });
  const inEnglish = { expectedInputLanguages: ['en'], outputLanguage: 'en' };

  expect(await summaryWriter()).toBe('model');
  expect(availability).toHaveBeenCalledWith(expect.objectContaining(inEnglish));
  expect(await draftSummary('It would not print.', 'model', never)).toBe('* All good');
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

  // It would have to bring gigabytes first, and nobody has asked for that.
  unavailable.mockResolvedValue('downloadable');
  expect(await summaryWriter()).toBe('phrases');

  vi.stubGlobal('Summarizer', undefined);
  expect(await summaryWriter()).toBe('phrases');
  expect(await draftSummary('Não imprimia.', 'phrases', never)).toBe('• Não imprimia.');
});

it('ends in phrases when the model fails or never ends', async () => {
  const destroy = vi.fn();
  const create = vi.fn().mockRejectedValue(new Error('out of memory'));
  vi.stubGlobal('Summarizer', { availability: vi.fn(), create });
  expect(await draftSummary('No imprimía.', 'model', never)).toBe('• No imprimía.');

  const whenStopped = (_: string, { signal }: { signal: AbortSignal }) =>
    new Promise((_, reject) => {
      const stop = () => reject(signal.reason as Error);
      signal.addEventListener('abort', stop);
      if (signal.aborted) {
        stop();
      }
    });
  create.mockResolvedValue({ summarize: whenStopped, destroy });
  const patience = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(patience.signal);
  const slow = draftSummary('No imprimía.', 'model', never);
  patience.abort();
  expect(await slow).toBe('• No imprimía.');

  // Whoever gives up does not want phrases either.
  const run = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(never);
  const stopped = draftSummary('No imprimía.', 'model', run.signal);
  run.abort();
  await expect(stopped).rejects.toThrow();
  expect(destroy).toHaveBeenCalledTimes(2);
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
