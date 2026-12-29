const most = 5;
const wordless = new Set(
  'para como este esta estos estas que por con del las los una uno unas unos más muy sin sobre desde hasta cuando donde pero también'.split(
    ' ',
  ),
);

const wordsOf = (sentence: string) =>
  new Set(
    (sentence.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !wordless.has(word)),
  );

/**
 * The most telling sentences of the notes, in the order they were written. The
 * beginning says what was wrong and the end how it was left, so those stay.
 * From the middle, the ones about what comes up most.
 */
export function noteHighlights(notes: string): string {
  const sentences = [
    ...new Set(
      notes
        // A stop inside `3.450` or `lumeapp.es` ends nothing.
        .split(/(?<=[.!?])\s+|\n+/u)
        .map((sentence) => sentence.trim())
        .filter(Boolean),
    ),
  ];
  const words = sentences.map(wordsOf);
  const times = new Map<string, number>();
  for (const word of words.flatMap((own) => [...own])) {
    times.set(word, (times.get(word) ?? 0) + 1);
  }
  const last = sentences.length - 1;
  const weights = words.map((own, index) => {
    if (index === 0 || index >= last - 1) {
      return Infinity;
    }
    const repeated = [...own].reduce((sum, word) => sum + (times.get(word) ?? 1) - 1, 0);
    return repeated / Math.sqrt(Math.max(own.size, 1));
  });
  const chosen = new Set(
    [...weights.keys()].sort((a, b) => (weights[b] ?? 0) - (weights[a] ?? 0) || a - b).slice(0, most),
  );
  return sentences
    .filter((_, index) => chosen.has(index))
    .map((sentence) => `• ${sentence}`)
    .join('\n');
}
