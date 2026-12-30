import type { ChatDoc } from '../domain/entities.js';

/** Local civil time, including the two occurrences of 02:00 when summer time ends. */
export function inQuietHours(range: ChatDoc['quietHours'], now = new Date()) {
  if (!range) return false;
  const local = new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).format(now);
  return range.start < range.end
    ? local >= range.start && local < range.end
    : local >= range.start || local < range.end;
}

export function parseQuietHours(start?: string, end?: string) {
  const valid = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!start || !end || !valid.test(start) || !valid.test(end) || start === end) return null;
  return { start, end };
}

const articles = new Set(['il', 'la', 'gli', 'le', 'lo', 'the']);
const sensitiveDetail =
  /^(?:no|non|mai|senza|nessun[oa]?|not|never|without|cannot|n't|ieri|oggi|domani|yesterday|today|tomorrow|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|january|february|march|april|may|june|july|august|september|october|november|december)$/u;

function tokens(value: string) {
  return (
    value
      .normalize('NFC')
      .toLowerCase()
      .replace(/[−–]/gu, '-')
      .replace(/([+-])\s+(?=\p{N})/gu, '$1')
      .replace(/n['’]t\b/gu, ' not')
      .match(/[+-]?\p{N}+(?:[.:,/-]\p{N}+)*%?|[\p{L}\p{M}]+|[?+#€$%]/gu) ?? []
  );
}

/** Match editorial variants, never a bag of shared words. Preserve order and signed figures. */
function editorialKey(item: { title: string; summary?: string; source?: string }) {
  const headline = tokens(item.title);
  if (!headline.some((word) => /[\p{L}\p{N}]/u.test(word))) return;
  let title = item.title.replace(/\s+/gu, ' ').trim();
  const suffix = title.split(/ [|–—-] /u).at(-1);
  if (item.source && suffix && suffix.toLowerCase() === item.source.toLowerCase()) {
    title = title.slice(0, -suffix.length - 3);
  }
  const core = tokens(title.replace(/^(?:video|foto|breaking news|ultim'ora) *: */iu, '')).filter(
    (word) => !articles.has(word),
  );
  // Short headlines must match exactly. A conflicting detail in the snippet also splits a group.
  const key = core.length >= 5 ? core : headline;
  const details = tokens(item.summary ?? '').filter(
    (word) => /\p{N}/u.test(word) || sensitiveDetail.test(word),
  );
  return JSON.stringify([key, details]);
}

export function editorialCandidates<T extends { title: string; summary?: string; source?: string }>(
  items: T[],
  excluded: string[] = [],
) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const text = (item.title + ' ' + (item.summary ?? '')).toLowerCase();
    if (excluded.some((word) => text.includes(word.toLowerCase()))) return false;
    const topic = editorialKey(item);
    if (!topic || seen.has(topic)) return false;
    seen.add(topic);
    return true;
  });
}
