import type { Embedder } from '../rag/embedder.js';
import { NullEmbedder } from '../rag/embedder.js';
import { cosineSimilarity } from '../rag/types.js';
import { childLogger } from '../utils/logger.js';

const log = childLogger('news');

export interface NewsItem {
  title: string;
  link: string;
  summary: string;
  source: string;
  /** publication time (ms epoch) when the feed provided a parseable date */
  publishedAt?: number;
}

export interface NewsRankingProfile {
  /** Stable chat identity/name, useful only for debug/log context. */
  chatName?: string | undefined;
  /** Terms inferred from recent chat messages and durable lore. */
  dynamicTerms?: string[] | undefined;
  /** Lore snippets used to bias the ranker toward the group's actual culture. */
  lore?: string[] | undefined;
}

export interface RankedNewsItem extends NewsItem {
  score: number;
  matchedTopics: string[];
  matchedTerms: string[];
}

const TOPIC_RULES: { topic: string; weight: number; terms: RegExp[] }[] = [
  {
    topic: 'AI',
    weight: 3.6,
    terms: [
      /\b(ai|a\.i\.|artificial intelligence|intelligenza artificiale|llm|llms|gpt|openai|gemini|claude|anthropic|deepseek|llama|mistral|qwen|ollama|grok)\b/i,
      /\b(model|modello|neural|machine learning|deep learning|generative|prompt|token|inference|transformer|agentic|diffusion)\b/i,
    ],
  },
  {
    topic: 'cybersecurity',
    weight: 3.5,
    terms: [
      /\b(cyber|cybersecurity|security|sicurezza informatica|hacker|hackers|hacking|malware|ransomware|phishing|exploit|trojan|spyware)\b/i,
      /\b(vulnerability|vulnerabilit|cve-\d+|zero-day|0-day|breach|data leak|botnet|infosec|ddos|apt|patch)\b/i,
    ],
  },
  {
    topic: 'IT/TLC',
    weight: 3.1,
    terms: [
      /\b(fibra|ftth|5g|6g|telecomunicazioni|telco|isp|starlink|satellite|banda larga|tim|vodafone|fastweb|iliad|open fiber|router|wi-?fi|networking|bgp|dns)\b/i,
      /\b(cloud|linux|kernel|server|datacenter|data center|hardware|cpu|gpu|nvidia|amd|intel|tsmc|semiconduttor|semiconductor|chip|asic|open source|devops|software)\b/i,
    ],
  },
  {
    topic: 'cinema/serie TV',
    weight: 3.3,
    terms: [
      /\b(film|cinema|movie|movies|regista|director|serie tv|tv series|miniserie|sci-?fi|fantascienza|fantasy|guerra|war movie|war drama|storico|historical|thriller|documentario)\b/i,
      /\b(hbo|apple tv|a24|villeneuve|nolan|tarantino|scorsese|ridley scott|fincher|miyazaki|kubrick|coppola|spielberg|cannes|venezia|venice|oscar|academy awards|trailer|box office)\b/i,
    ],
  },
  {
    topic: 'videogiochi',
    weight: 3.2,
    terms: [
      /\b(videogame|videogames|videogioco|videogiochi|gaming|steam|playstation|ps5|ps6|xbox|nintendo|switch|pc gaming|rpg|jrpg|indie|dlc|espansione|patch notes)\b/i,
      /\b(fromsoftware|valve|rockstar|cd projekt|kojima|capcom|bethesda|sony|unreal engine|godot|cyberpunk|elden ring|gta|baldurs gate|baldur's gate)\b/i,
    ],
  },
];

const OFF_TOPIC_PATTERNS: RegExp[] = [
  /\b(migrant[ie]|barcon[ei]|gommon[ei]|lampedusa|sea\s?watch|alarm\s?phone|scafist[ai]|trafficanti di uomini|naufragio|immigrazion[ei]|sbarch[ei]|canale di sicilia|ong)\b/i,
  /\b(manovra|legge di bilancio|commissione bilancio|condono|quota\s?64|irpef|elezioni|parlamento|senato|camera dei deputati|governo|meloni|salvini|schlein|conte|partit[oi]|comunist[ai]|fascist[ai]|sondagg[io])\b/i,
  /\b(cronaca nera|omicidio|femminicidio|stupro|rissa|accoltellat[oi]|incidente stradale|frana|maltempo|allerta meteo|alluvion[ei])\b/i,
  /\b(oroscop[oi]|astrolog[ia]|zodiaco|astrology|horoscope|grande fratello|sanremo|reality tv|isola dei famosi|kardashian|celebrity gossip|onlyfans|cinepanetton[ei])\b/i,
];

const DOMAIN_ANCHOR_QUERY =
  'AI artificial intelligence LLM cybersecurity hacking IT TLC telecom networking hardware chips datacenter cloud Linux quality cinema movies TV series sci-fi fantasy historical war auteur directors videogames gaming';

const BASE_GOONERS_TERMS = [
  'AI',
  'LLM',
  'OpenAI',
  'Gemini',
  'Claude',
  'cybersecurity',
  'sicurezza',
  'hacker',
  'malware',
  'CVE',
  'fibra',
  '5G',
  'telecomunicazioni',
  'datacenter',
  'cloud',
  'Linux',
  'chip',
  'GPU',
  'cinema',
  'film',
  'regista',
  'serie',
  'fantascienza',
  'fantasy',
  'storico',
  'guerra',
  'Villeneuve',
  'Nolan',
  'Scorsese',
  'HBO',
  'A24',
  'videogiochi',
  'gaming',
  'Steam',
  'PlayStation',
  'Nintendo',
];

export function isOffTopicNews(item: Pick<NewsItem, 'title' | 'summary' | 'source'>): boolean {
  const haystack = `${item.title} ${item.summary} ${item.source}`;
  return OFF_TOPIC_PATTERNS.some((pattern) => pattern.test(haystack));
}

/**
 * Minimal RSS/Atom reader (no dependencies): fetches the configured feeds and returns ONLY items
 * published within `maxAgeHours`, newest first. Parsing is regex-based and degrades to [] on junk.
 * Items without a parseable date are dropped (we cannot prove they are recent).
 */
export class NewsService {
  constructor(
    private readonly feeds: string[],
    private readonly timeoutMs = 8000,
    private readonly maxAgeHours = 12,
    private readonly embedder: Embedder = new NullEmbedder(),
    private readonly semantic: { topK: number; minScore: number } = { topK: 3, minScore: 0.3 },
  ) {}

  get enabled(): boolean {
    return this.feeds.length > 0;
  }

  /** Fresh items (within maxAgeHours) across all feeds, de-duplicated, newest first. */
  async recent(perFeed = 12): Promise<NewsItem[]> {
    const lists = await Promise.all(this.feeds.map((f) => this.fetchFeed(f, perFeed)));
    const cutoff = Date.now() - this.maxAgeHours * 3600_000;
    const today = startOfUtcDay(Date.now());
    const seen = new Set<string>();
    const out: NewsItem[] = [];
    for (const list of lists) {
      for (const item of list) {
        if (
          item.publishedAt === undefined ||
          item.publishedAt < cutoff ||
          item.publishedAt < today
        ) {
          continue;
        }
        const key = item.title.toLowerCase().slice(0, 60);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
    out.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
    return out;
  }

  /** Fresh items ranked for the target chat/group. */
  async ranked(profile: NewsRankingProfile = {}, perFeed = 16): Promise<RankedNewsItem[]> {
    const items = await this.recent(perFeed);
    if (this.embedder.enabled) return this.rankSemantic(items, profile);
    return rankNews(items, profile);
  }

  /** A pick among fresh, on-theme recent items. */
  async pickOne(profile: NewsRankingProfile = {}): Promise<RankedNewsItem | null> {
    const items = await this.recent();
    if (items.length === 0) return null;
    const ranked = this.embedder.enabled
      ? await this.rankSemantic(items, profile)
      : rankNews(items, profile);
    const pool = ranked.slice(0, Math.min(ranked.length, 5));
    return weightedPick(pool);
  }

  private async rankSemantic(
    items: NewsItem[],
    profile: NewsRankingProfile,
  ): Promise<RankedNewsItem[]> {
    const filtered = items.filter((item) => !isOffTopicNews(item));
    if (filtered.length === 0) return [];
    const chatTerms = [...(profile.dynamicTerms ?? []), ...(profile.lore ?? [])]
      .join(' ')
      .trim()
      .slice(0, 600);
    const topic = `${DOMAIN_ANCHOR_QUERY} ${chatTerms}`.trim();
    const texts = [topic, ...filtered.map((i) => `${i.title} ${i.summary} ${i.source}`)];
    const vectors = await this.embedder.embed(texts);
    const topicVec = vectors[0] ?? [];
    if (topicVec.length === 0) return rankNews(filtered, profile);
    const newest = Math.max(0, ...filtered.map((i) => i.publishedAt ?? 0));
    const sixHours = 6 * 3600_000;
    return filtered
      .map((item, idx) => {
        const haystack = `${item.title} ${item.summary} ${item.source}`.toLowerCase();
        const lexicalTopics: string[] = [];
        let lexicalBoost = 0;
        for (const rule of TOPIC_RULES) {
          const hits = rule.terms.filter((r) => r.test(haystack)).length;
          if (hits > 0) {
            lexicalTopics.push(rule.topic);
            lexicalBoost += Math.min(0.6, rule.weight * 0.1 + hits * 0.08);
          }
        }
        const cosine = cosineSimilarity(topicVec, vectors[idx + 1] ?? []);
        const age = newest > 0 && item.publishedAt ? newest - item.publishedAt : 0;
        const recency = Math.max(0, 0.2 - age / sixHours / 10);
        const semanticTag =
          cosine >= this.semantic.minScore ? [`semantic:${cosine.toFixed(2)}`] : [];
        return {
          ...item,
          score: cosine + lexicalBoost + recency,
          matchedTopics: [...lexicalTopics, ...semanticTag],
          matchedTerms: [],
        };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
      .slice(0, Math.max(this.semantic.topK, filtered.length));
  }

  private async fetchFeed(url: string, limit: number): Promise<NewsItem[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'GoonersBot/1.0 (+rss)',
          Accept: 'application/rss+xml, application/xml, text/xml',
        },
      });
      if (!res.ok) return [];
      const xml = await res.text();
      return parseFeed(xml, hostOf(url)).slice(0, limit);
    } catch (err) {
      log.debug({ err, url }, 'feed fetch failed');
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

export function rankNews(items: NewsItem[], profile: NewsRankingProfile = {}): RankedNewsItem[] {
  const dynamicTerms = normalizeTerms([
    ...BASE_GOONERS_TERMS,
    ...(profile.dynamicTerms ?? []),
    ...(profile.lore ?? []),
  ]);
  const newest = Math.max(0, ...items.map((i) => i.publishedAt ?? 0));
  const sixHours = 6 * 3600_000;

  return items
    .filter((item) => !isOffTopicNews(item))
    .map((item) => {
      const haystack = `${item.title} ${item.summary} ${item.source}`.toLowerCase();
      const matchedTopics: string[] = [];
      const matchedTerms: string[] = [];
      let score = 0;

      for (const rule of TOPIC_RULES) {
        const hits = rule.terms.filter((r) => r.test(haystack)).length;
        if (hits > 0) {
          matchedTopics.push(rule.topic);
          score += rule.weight + Math.min(1.5, hits * 0.5);
        }
      }

      for (const term of dynamicTerms) {
        if (term.length < 3) continue;
        if (haystack.includes(term.toLowerCase())) {
          matchedTerms.push(term);
          score += term.length > 6 ? 0.9 : 0.45;
        }
      }

      const age = newest > 0 && item.publishedAt ? newest - item.publishedAt : 0;
      score += Math.max(0, 2 - age / sixHours);
      if (matchedTopics.length === 0 && matchedTerms.length === 0) score -= 2.5;

      return { ...item, score, matchedTopics, matchedTerms: matchedTerms.slice(0, 8) };
    })
    .sort((a, b) => b.score - a.score || (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
}

function weightedPick(items: RankedNewsItem[]): RankedNewsItem | null {
  if (items.length === 0) return null;
  const min = Math.min(...items.map((i) => i.score));
  const weights = items.map((i) => Math.max(0.25, i.score - min + 0.5));
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < items.length; i += 1) {
    roll -= weights[i] ?? 0;
    if (roll <= 0) return items[i] ?? null;
  }
  return items[0] ?? null;
}

function normalizeTerms(terms: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    for (const term of raw.split(/[^a-zA-Z0-9À-ÿ+#.]+/)) {
      const cleaned = term.trim();
      if (cleaned.length < 3 || STOPWORDS.has(cleaned.toLowerCase())) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
      if (out.length >= 80) return out;
    }
  }
  return out;
}

function startOfUtcDay(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

const STOPWORDS = new Set([
  'che',
  'con',
  'del',
  'della',
  'delle',
  'degli',
  'gli',
  'per',
  'una',
  'uno',
  'the',
  'and',
  'for',
  'you',
  'are',
  'from',
  'this',
  'that',
  'have',
  'has',
  'not',
  'but',
  'come',
  'sono',
  'non',
  'sul',
  'nel',
  'tra',
]);

/** Parse RSS <item> or Atom <entry> blocks into NewsItems (with publishedAt when present). */
export function parseFeed(xml: string, source: string): NewsItem[] {
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  const items: NewsItem[] = [];
  for (const block of blocks) {
    const title = clean(pick(block, 'title'));
    if (!title) continue;
    const link = clean(pickLink(block));
    const summary = clean(
      pick(block, 'description') || pick(block, 'summary') || pick(block, 'content'),
    ).slice(0, 280);
    const dateStr = clean(
      pick(block, 'pubDate') ||
        pick(block, 'published') ||
        pick(block, 'updated') ||
        pick(block, 'dc:date'),
    );
    const ts = dateStr ? Date.parse(dateStr) : NaN;
    const item: NewsItem = { title, link, summary, source };
    if (!Number.isNaN(ts)) item.publishedAt = ts;
    items.push(item);
  }
  return items;
}

function pick(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m?.[1] ?? '';
}

/** RSS <link>url</link> or Atom <link href="url" />. */
function pickLink(block: string): string {
  const rss = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
  if (rss?.[1]?.trim()) return rss[1];
  const atom = block.match(/<link\b[^>]*href=["']([^"']+)["']/i);
  return atom?.[1] ?? '';
}

function clean(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'rss';
  }
}
