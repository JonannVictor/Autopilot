// Repetition check. The model receives the recent history and is told not to
// repeat it; this check catches what it repeats anyway — against the
// organization's content and against the other pieces of the same batch.
// Word-set similarity (Jaccard) over titles and topics, ignoring accents,
// case and filler words. Semantic similarity (embeddings) can replace it later
// without changing the callers.

import { createHash } from 'node:crypto';
import { foldText } from '@/lib/strategy/validate';

const STOPWORDS = new Set(
  'a o as os um uma uns umas de da do das dos em na no nas nos para pra por com sem sobre que e ou se seu sua seus suas voce voces nosso nossa como mais menos ja ate ao aos isso esse essa este esta the and'.split(
    ' ',
  ),
);

export function keywords(text: string | null | undefined): Set<string> {
  if (!text) return new Set();
  return new Set(
    foldText(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1 && !STOPWORDS.has(word)),
  );
}

/** Jaccard similarity of the keyword sets (0–1). */
export function similarity(a: string | null | undefined, b: string | null | undefined): number {
  const left = keywords(a);
  const right = keywords(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared);
}

/** Same thresholds everywhere: tuned to catch rewordings, not shared subjects. */
export const REPETITION = { title: 0.7, topic: 0.85 } as const;

export type Comparable = { format: string; title: string; topic: string | null; contentHash?: string | null };

/** Normalized fingerprint of a piece (content_items.content_hash). */
export function contentHash(piece: Pick<Comparable, 'format' | 'title' | 'topic'>): string {
  const key = [piece.format, [...keywords(piece.topic)].sort().join(' '), [...keywords(piece.title)].sort().join(' ')].join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

/**
 * The earlier piece this one repeats, or null. Repeats: the same fingerprint,
 * a near-identical title (any format), or a near-identical topic in the same
 * format (the same subject as a post and as a story is repurposing, not a repeat).
 */
export function findRepeated<T extends Comparable>(piece: Comparable, earlier: readonly T[]): T | null {
  const hash = piece.contentHash ?? contentHash(piece);
  for (const other of earlier) {
    if (other.contentHash && other.contentHash === hash) return other;
    if (similarity(piece.title, other.title) >= REPETITION.title) return other;
    if (piece.format === other.format && similarity(piece.topic, other.topic) >= REPETITION.topic) return other;
  }
  return null;
}
