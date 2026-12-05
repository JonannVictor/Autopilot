// Text helpers for content: captions and scripts keep their line breaks (a
// caption is paragraphs, a story is a single frame of up to 3 short lines), unlike the one-line
// texts of the strategy (cleanText in lib/strategy/validate.ts).

/** Trims lines, collapses spaces inside lines and runs of blank lines, cuts at a line/word boundary. */
export function cleanMultiline(value: string, max: number): string {
  const text = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const boundary = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '));
  return (boundary > max * 0.6 ? cut.slice(0, boundary) : cut).replace(/[\s,;:–-]+$/, '').trim();
}

/** Sentences of one line, keeping their punctuation. */
function sentences(line: string): string[] {
  return line.split(/(?<=[.!?…])\s+/);
}

/** "Tela 2: ", "Cena 1 (0-3s): ", "Slide 3 - " — the label of a story frame / reel scene line. */
const LINE_LABEL = /^((?:tela|cena|slide|parte)\s*\d+[^:\n]{0,20}[:–-]\s*)/i;

/**
 * Removes every sentence for which `reject` is true, line by line, keeping the
 * rest of the text (and its line breaks). A frame/scene label stays with what
 * is left of its line; a line left with nothing but its label goes away.
 * Returns how many sentences were removed.
 */
export function removeSentences(text: string, reject: (sentence: string) => boolean): { text: string; removed: number } {
  let removed = 0;
  const lines = text.split('\n').map((line) => {
    if (!line.trim()) return line;
    const label = line.match(LINE_LABEL)?.[1] ?? '';
    const kept = sentences(line.slice(label.length)).filter((sentence) => {
      if (!reject(sentence)) return true;
      removed++;
      return false;
    });
    const rest = kept.join(' ').trim();
    return rest ? `${label}${rest}` : '';
  });
  if (removed === 0) return { text, removed };
  return {
    text: lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    removed,
  };
}
