import { expect, it } from 'vitest';

import { noteHighlights } from '../../src/room/note-highlights';

it('keeps short notes whole, one sentence in each line', () => {
  expect(noteHighlights('No imprimía. Era el controlador.\nAvisar a compras')).toBe(
    '• No imprimía.\n• Era el controlador.\n• Avisar a compras',
  );
});

it('does not cut amounts, versions or addresses', () => {
  expect(noteHighlights('Presupuesto de 3.450,50 € en app.lumeapp.es con la 0.4.1. Correcto.')).toBe(
    '• Presupuesto de 3.450,50 € en app.lumeapp.es con la 0.4.1.\n• Correcto.',
  );
});

it('keeps the beginning, the end and what comes up most', () => {
  const kept = noteHighlights(
    [
      'La impresora de etiquetas no imprime.',
      'Hoy hace frío.',
      'La impresora estaba apagada en Windows.',
      'Me ha contado sus vacaciones.',
      'Reinstalo la impresora con el controlador nuevo.',
      'Mientras tanto, un café.',
      'Queda funcionando.',
      'Pendiente: pedir otro cable.',
    ].join(' '),
  ).split('\n');
  expect(kept).toEqual([
    '• La impresora de etiquetas no imprime.',
    '• La impresora estaba apagada en Windows.',
    '• Reinstalo la impresora con el controlador nuevo.',
    '• Queda funcionando.',
    '• Pendiente: pedir otro cable.',
  ]);
});

it('has nothing to say about nothing', () => {
  expect(noteHighlights(' \n ')).toBe('');
});
