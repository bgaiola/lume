import { setTexts } from '@lume/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { draftSummary, summaryWriter } from '../../src/room/summary';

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
