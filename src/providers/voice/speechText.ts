/** Remove formatting once, before segmenting. Keep literal comparisons such as "2 < 3 e 5 > 4". */
export function speakableText(text: string): string {
  return text
    .replace(
      /<\/?(?:b|strong|i|em|u|ins|s|strike|del|span|tg-spoiler|tg-emoji|a|code|pre|blockquote|br)(?:\s+[^<>]*)?\/?>/gi,
      ' ',
    )
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/@([A-Za-z0-9_]{2,})/g, '$1')
    .replace(/[*_\x60~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Split the complete normalized input. Prefer a sentence, then a clause, then a word.
 * A long continuous token can break only at a Unicode grapheme boundary.
 */
export function speechChunks(text: string, limit: number): string[] {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid TTS chunk length');
  if (!text.length) return [];
  if (text.length <= limit) return [text];
  const boundaries = new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(text);
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    if (text.length - start <= limit) {
      chunks.push(text.slice(start));
      break;
    }
    let end = start + limit;
    const candidate = text.slice(start, end + 1);
    let sentence = 0,
      clause = 0,
      blank = 0;
    for (const match of candidate.matchAll(/\s/gu)) {
      const index = match.index!;
      blank = index;
      const previous = candidate[index - 1] ?? '';
      if (/[.!?…。！？]/u.test(previous)) sentence = index;
      else if (/[,;:]/u.test(previous)) clause = index;
    }
    const cut = [sentence, clause].find((pos) => pos >= limit * 0.45) || blank;
    if (cut) end = start + cut;
    else {
      const segment = boundaries.containing(end);
      if (segment) end = segment.index;
      if (end <= start) throw new RangeError('TTS chunk smaller than one grapheme');
    }
    chunks.push(text.slice(start, end));
    start = end;
    if (text[start] === ' ') start++;
  }
  return chunks;
}
