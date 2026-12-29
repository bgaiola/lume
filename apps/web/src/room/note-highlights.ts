/** Pick recurring topics in a bounded note and keep the chosen sentences in reading order. */
export function noteHighlights(note: string): string {
  const sentences = Array.from(
    new Set(
      note
        .match(/[^.!?\n]+[.!?]?/gu)
        ?.map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  if (!sentences.length) {
    return '';
  }
  const stop = new Set(
    'para como este esta esta que por con del una los las uma dos das com foi the and for from this with was were'.split(
      ' ',
    ),
  );
  const words = sentences.map(
    (sentence) =>
      new Set(
        (sentence.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
          (word) => !stop.has(word),
        ),
      ),
  );
  const counts = new Map<string, number>();
  for (const sentence of words) {
    for (const word of sentence) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  const ranked = words.map((tokens, index) => {
    const total = [...tokens].reduce((sum, word) => sum + (counts.get(word) ?? 1) - 1, 0);
    return { index, weight: total / Math.sqrt(Math.max(tokens.size, 1)) };
  });
  return ranked
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .slice(0, 3)
    .sort((a, b) => a.index - b.index)
    .map(({ index }) => '• ' + sentences[index])
    .join('\n');
}
