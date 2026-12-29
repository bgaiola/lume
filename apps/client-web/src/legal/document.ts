/**
 * The texts are data, so that every document looks the same and a test can
 * read them. `[words](address)` is a link.
 */
export type LegalBlock =
  | string
  | { type: 'list' | 'ordered'; items: readonly string[] }
  | { type: 'table'; head: readonly string[]; rows: readonly (readonly string[])[] }
  | { type: 'note'; text: string };

export interface LegalDocument {
  title: string;
  /** What the reader finds here, in one or two sentences. */
  intro: string;
  sections: readonly { title: string; blocks: readonly LegalBlock[] }[];
}
