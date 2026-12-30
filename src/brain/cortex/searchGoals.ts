import type { CortexToolCall } from './schema.js';

const catalogTerms = new Set(
  'anime episode episodes season latest next release date uscita quando esce data stagione puntata episodio nuova nuovo ultimo ultima di del the of'.split(
    ' ',
  ),
);
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Suppress a generic lookup only when its subject and qualifiers are known to the
 * structured source. Unknown topics and requests for other facts remain independent. */
export function distinctSearchGoals(calls: CortexToolCall[]): CortexToolCall[] {
  const sources = calls.filter((c) => c.tool === 'anime_knowledge' || c.tool === 'anime_archive');
  if (!sources.length) return calls;
  return calls.filter((call) => {
    if (call.tool !== 'web_search') return true;
    const terms = words(call.query || call.args?.query || '');
    return !sources.some((source) => {
      const title = words(source.args?.title || source.query || '');
      if (!title.length || !terms.length) return false;
      const topic = title.filter((t) => !catalogTerms.has(t));
      const subject = topic.some((t) => terms.includes(t) && /\p{L}/u.test(t));
      if (!subject) return false;
      const allowed = new Set([...title, ...words(source.args?.episode || '')]);
      return (
        terms.every((t) => allowed.has(t) || catalogTerms.has(t)) &&
        (topic.every((t) => terms.includes(t)) ||
          (terms.includes(topic[0]!) &&
            !!source.args?.episode &&
            terms.includes(source.args.episode)))
      );
    });
  });
}
