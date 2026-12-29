import { expect, it } from 'vitest';

import { changesIn, editsAfter } from '../../src/panel/use-edits';

const saved = { outcome: null as string | null, summary: 'Impresora', notes: 'Llamar en marzo' };

it('sends only what somebody has changed', () => {
  expect(changesIn({}, saved)).toEqual({});
  expect(changesIn({ summary: 'Impresora nueva' }, saved)).toEqual({ summary: 'Impresora nueva' });
  expect(changesIn({ summary: 'Impresora  ', outcome: null }, saved)).toEqual({});
  expect(changesIn({ notes: '' }, saved)).toEqual({ notes: '' });
});

it('follows what others save in the rest', () => {
  const edits = { summary: 'Impresora nueva' };
  const later = { ...saved, notes: 'Llamar en marzo. Y en abril.' };
  expect({ ...later, ...edits }.notes).toBe('Llamar en marzo. Y en abril.');
  expect(changesIn(edits, later)).toEqual({ summary: 'Impresora nueva' });
});

it('keeps what was written while the rest was being saved', () => {
  const sent = { summary: 'Impresora nueva', outcome: 'RESOLVED' };
  expect(editsAfter({ ...sent }, sent)).toEqual({});
  expect(editsAfter({ ...sent, summary: 'Impresora nueva y papel' }, sent)).toEqual({
    summary: 'Impresora nueva y papel',
  });
  expect(editsAfter({ ...sent, notes: 'Otra cosa' }, sent)).toEqual({ notes: 'Otra cosa' });
});
