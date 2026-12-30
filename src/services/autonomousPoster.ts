import { editorialCandidates } from '../news/preferences.js';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/index.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Storage } from '../storage/index.js';
import type { LLMProvider } from '../providers/llm/types.js';
import type { NewsService, RankedNewsItem } from '../news/newsService.js';
import type { ImageFinder } from '../media/imageFinder.js';
import type { LoreEngine } from '../memory/loreEngine.js';
import type { GroupQuotaService } from './groupQuota.js';
import { buildGeneratorSystem } from '../prompts/generator.js';
import { childLogger } from '../utils/logger.js';

const log = childLogger('autopost');

const NEWS_CURATOR_SCHEMA = z.object({
  selectedIndex: z.number().int().nullable(),
  reason: z.string().max(240),
});

/**
 * Trim to <= maxChars WITHOUT cutting mid-sentence: keep the longest prefix that ends on a sentence
 * boundary (. ! ? or a URL) within the cap. Falls back to a word boundary if there is no sentence end.
 */
function trimToSentence(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastEnd = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('! '),
    slice.lastIndexOf('? '),
    slice.lastIndexOf('\n'),
  );
  if (lastEnd > maxChars * 0.5) return slice.slice(0, lastEnd + 1).trim();
  const lastSpace = slice.lastIndexOf(' ');
  return (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trim();
}

export interface PostDelivery {
  begin(): Promise<boolean>;
  sent(messageId: number, telegramTopicId?: number | null): Promise<void>;
  release(dispatched: boolean): Promise<void>;
}

export async function publishOnce<T extends { message_id: number; message_thread_id?: number }>(
  delivery: PostDelivery | undefined,
  send: () => Promise<T | undefined>,
) {
  if (delivery && !(await delivery.begin())) return;
  let result: T | undefined;
  try {
    result = await send();
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'error_code' in error ? error.error_code : undefined;
    if (typeof code === 'number' && code >= 400 && code < 500) await delivery?.release(true);
    throw error;
  }
  if (result?.message_id && delivery) {
    await delivery
      .sent(result.message_id, result.message_thread_id ?? null)
      .catch(() => log.error('news receipt unavailable, automatic resend blocked'));
  }
  return result;
}

export interface AutoPost {
  delivery?: PostDelivery;
  text: string;
  imageBuffer?: Buffer;
  link?: string;
}

/**
 * Composes an unprompted, in-character post: either a styled take on a current event (RSS) with the
 * source link, or a commented waifu/anime image (fetched + vision-verified). Used by the scheduler's
 * probabilistic tick and by the /news command (forced). Returns null when nothing could be composed.
 */
export class AutonomousPoster {
  constructor(
    private readonly llm: LLMProvider,
    private readonly news: NewsService,
    private readonly images: ImageFinder,
    private readonly config: AppConfig,
    private readonly storage: Storage,
    private readonly lore: LoreEngine,
    private readonly quota: GroupQuotaService,
  ) {}

  get enabled(): boolean {
    return this.news.enabled || this.images.enabled;
  }

  /** Compose a post for a chat. `prefer` forces a kind (used by /news); otherwise rolls by config. */
  async compose(
    language: string,
    prefer?: 'news' | 'image',
    context?: { chatId?: number | undefined; chatName?: string | undefined },
  ): Promise<AutoPost | null> {
    const wantImage =
      prefer === 'image' ||
      (prefer !== 'news' &&
        this.images.enabled &&
        Math.random() < this.config.auto.autopostImageRatio);

    if (wantImage && this.images.enabled) {
      const post = await this.imagePost(language, context);
      if (post) return post;
    }
    const news = await this.newsPost(language, context);
    if (news) return news;
    // if news failed but images are on and we didn't already try them, fall back to an image
    if (!prefer && !wantImage && this.images.enabled) {
      return this.imagePost(language, context);
    }
    return null;
  }

  private async imagePost(
    language: string,
    context?: { chatId?: number | undefined; chatName?: string | undefined },
  ): Promise<AutoPost | null> {
    // Post about what this group is actually into rather than the bot's generic taste. A chat
    // that has been discussing one series for weeks gets art of that series.
    const hint = await this.affinityImageHint(context?.chatId);
    const img = (await this.images.find(hint)) ?? (hint ? await this.images.find() : null);
    if (!img || !(await this.reserve(context?.chatId, 'image', imageKey(img.buffer)))) return null;
    const comment = await this.styledLine(
      language,
      `You are about to post this image in the group (you picked it). What you see: "${img.description}". ` +
        'Drop a short in-character line reacting to it / hyping it. One or two lines.',
    );
    const post: AutoPost = { text: comment || '👀', imageBuffer: img.buffer };
    return post;
  }

  private async newsPost(
    language: string,
    context?: { chatId?: number | undefined; chatName?: string | undefined },
  ): Promise<AutoPost | null> {
    if (!this.news.enabled) return null;
    if (
      context?.chatId !== undefined &&
      !(await this.quota.reserve(context.chatId, 'news')).allowed
    ) {
      return null;
    }
    const profile = await this.newsProfile(context);
    const settings =
      context?.chatId !== undefined ? await this.storage.chats?.get?.(context.chatId) : null;
    const ranked = await this.news.ranked({
      ...profile,
      dynamicTerms: [...(settings?.newsPreferred ?? []), ...profile.dynamicTerms],
    });
    const candidates = editorialCandidates(ranked, settings?.newsExcluded);
    const chatId = context?.chatId;
    const ticket = randomUUID();
    const item = await this.pickCuratedUnseenNews(candidates, ticket, chatId);
    if (!item) return null;
    const key = `news:${normalizeNewsKey(item.link || item.title)}`;
    const history = this.storage.autopostHistory;
    const delivery: PostDelivery | undefined =
      chatId === undefined
        ? undefined
        : {
            begin: () => history.begin(chatId, key, ticket),
            sent: (messageId, telegramTopicId) =>
              history.sent(
                chatId,
                key,
                ticket,
                messageId,
                telegramTopicId === undefined ? undefined : { telegramTopicId, title: item.title },
              ),
            release: (dispatched) => history.release(chatId, key, ticket, dispatched),
          };
    log.info(
      {
        chatId: context?.chatId,
        title: item.title,
        source: item.source,
        score: Number(item.score.toFixed(2)),
        matchedTopics: item.matchedTopics,
        matchedTerms: item.matchedTerms.slice(0, 5),
      },
      'picked ranked news item',
    );
    const comment = await this.styledLine(
      language,
      'You JUST read this news (it is from the last few hours). Talk to the group like you just saw ' +
        'it: open by telling them what happened in your own words and drop the LINK inline right in ' +
        'the first sentence (paste the raw URL inline, not at the bottom), then add a sharp, witty, ' +
        'intelligent in-character take. No preamble, no "ecco"/"here is", no neutral summary, and ' +
        'do not announce that you read news. React directly to the substance of the story (AI, ' +
        'quality cinema/TV series, videogames, cybersecurity, IT or telecoms); never force unrelated ' +
        'waifu, crypto, or dating jokes onto a serious story. ' +
        'HARD LIMIT: stay UNDER 600 characters total and ALWAYS finish your last sentence (a clean ' +
        'punchline) - never get cut off, never trail into "...". Be punchy, not didascalic. ' +
        `Why this was selected: topics=${item.matchedTopics.join(', ') || 'curated'}; ` +
        `terms=${item.matchedTerms.slice(0, 6).join(', ') || 'none'}. ` +
        `Headline: "${item.title}". ${item.summary ? `Context: "${item.summary}". ` : ''}` +
        `LINK to paste inline: ${item.link}`,
      600,
    );
    if (!comment) {
      await delivery?.release(false);
      return null;
    }
    // the model should weave the link in; if it didn't, append it as a fallback so it is never lost
    const text = item.link && !comment.includes(item.link) ? `${comment}\n\n${item.link}` : comment;
    const post: AutoPost = { text, ...(delivery ? { delivery } : {}) };
    if (item.link) post.link = item.link;
    return post;
  }

  private async pickCuratedUnseenNews(
    candidates: RankedNewsItem[],
    ticket: string,
    chatId?: number,
  ): Promise<RankedNewsItem | null> {
    let pool = candidates.slice(0, 12);
    for (let attempt = 0; attempt < 3 && pool.length > 0; attempt += 1) {
      const curated = await this.curateNewsCandidates(pool);
      if (curated.decision === 'reject') {
        log.info({ chatId, reason: curated.reason }, 'news curator rejected all candidates');
        return null;
      }
      if (curated.decision === 'pick') {
        const picked = pool[curated.index]!;
        const key = `news:${normalizeNewsKey(picked.link || picked.title)}`;
        if (await this.reserve(chatId, 'news', key, ticket)) return picked;
        pool = pool.filter((_, idx) => idx !== curated.index);
        continue;
      }
      // Provider error fallback: pick first unseen pre-filtered ranked item.
      return this.pickUnseenNews(pool, ticket, chatId);
    }
    return null;
  }

  private async curateNewsCandidates(
    candidates: RankedNewsItem[],
  ): Promise<
    | { decision: 'pick'; index: number; reason: string }
    | { decision: 'reject'; reason: string }
    | { decision: 'fallback' }
  > {
    if (typeof this.llm.jsonCompletion !== 'function') return { decision: 'fallback' };
    const list = candidates
      .map(
        (item, idx) =>
          `${idx}: [${item.source}] ${item.title}${item.summary ? ` — ${item.summary.slice(0, 160)}` : ''}`,
      )
      .join('\n');
    try {
      const result = await this.llm.jsonCompletion({
        system: [
          'Sei il curatore editoriale di un gruppo Telegram.',
          'ACCETTA SOLO notizie ad alto valore in questi ambiti:',
          '- AI / LLM / ricerca AI / modelli / hardware AI',
          '- Cybersecurity (vulnerabilità, attacchi reali, patch, privacy tecnica, infosec)',
          '- IT e TLC (fibra, 5G/6G, telecomunicazioni, reti, satellite, cloud, Linux, server, CPU/GPU, chip, software)',
          '- Videogiochi di spessore (nuove uscite rilevanti, studi seri, tech gaming, industria)',
          '- Film e Serie TV DI QUALITÀ: fantascienza, storici, guerra, fantasy, thriller d’autore, registi famosi (es. Villeneuve, Nolan, Scorsese, Ridley Scott, Fincher, Miyazaki), serie prestige (HBO, Apple TV, A24, ecc.)',
          'SCARTA SEMPRE (usa selectedIndex: null se nessun titolo è all’altezza):',
          '- Politica, governo, parlamento, partiti, manovre fiscali, elezioni',
          '- Migranti, barconi, gommoni, Lampedusa, cronaca nera, incidenti, maltempo',
          '- Gossip, celebrity, reality TV, astrologia, oroscopi, app di incontri clickbait',
          '- Film/serie slop, cinepanettoni, polemiche di botteghino vuote, liste clickbait senza sostanza',
          'Rispondi SOLO con JSON valido: {"selectedIndex": <indice 0..N-1 o null>, "reason": "<breve motivo>"}.',
        ].join('\n'),
        prompt: `Scegli la notizia migliore per il gruppo tra queste (oppure null se nessuna merita):\n\n${list}`,
        schema: NEWS_CURATOR_SCHEMA,
        temperature: 0.2,
        maxTokens: 200,
      });
      if (!result) return { decision: 'fallback' };
      if (result.selectedIndex === null) {
        return { decision: 'reject', reason: result.reason };
      }
      if (result.selectedIndex >= 0 && result.selectedIndex < candidates.length) {
        return { decision: 'pick', index: result.selectedIndex, reason: result.reason };
      }
      return { decision: 'fallback' };
    } catch (err) {
      log.warn({ err }, 'news curator LLM failed; falling back to ranked filter');
      return { decision: 'fallback' };
    }
  }

  private async pickUnseenNews(
    candidates: Awaited<ReturnType<NewsService['ranked']>>,
    ticket: string,
    chatId?: number,
  ): Promise<Awaited<ReturnType<NewsService['ranked']>>[number] | null> {
    for (const item of candidates.slice(0, 12)) {
      const key = `news:${normalizeNewsKey(item.link || item.title)}`;
      if (await this.reserve(chatId, 'news', key, ticket)) return item;
    }
    return null;
  }

  private async reserve(
    chatId: number | undefined,
    kind: 'news' | 'image',
    key: string,
    ticket?: string,
  ): Promise<boolean> {
    if (chatId === undefined) return true;
    try {
      return await this.storage.autopostHistory.reserve(chatId, kind, key, ticket);
    } catch (err) {
      log.warn({ err, chatId, kind }, 'autopost dedupe reservation failed');
      return false;
    }
  }

  private async newsProfile(context?: {
    chatId?: number | undefined;
    chatName?: string | undefined;
  }): Promise<{ chatName?: string | undefined; dynamicTerms: string[]; lore: string[] }> {
    if (!context?.chatId) {
      return { chatName: context?.chatName, dynamicTerms: [], lore: [] };
    }
    try {
      const [messages, lore] = await Promise.all([
        this.storage.messages.getRecent(context.chatId, 80, null),
        this.lore.topLore(context.chatId, 12),
      ]);
      const dynamicTerms = messages
        .filter((m) => !m.isBot)
        .flatMap((m) => [
          m.message.messageText ?? '',
          m.message.imageDescription ?? '',
          m.message.voiceDescription ?? '',
        ]);
      // Durable interests outweigh a single loud hour of chat, so they are prepended rather than
      // mixed in: what the group cares about is more stable than what it happened to type today.
      const interests = await this.affinityTerms(context.chatId);
      return {
        chatName: context.chatName,
        dynamicTerms: [...interests, ...dynamicTerms],
        lore: lore.map((m) => m.text),
      };
    } catch (err) {
      log.debug({ err, chatId: context.chatId }, 'news profile fallback');
      return { chatName: context.chatName, dynamicTerms: [], lore: [] };
    }
  }

  /**
   * The chat's strongest established interest, as an image search hint.
   *
   * Only established interests qualify: one passing mention is not a taste, and turning it into
   * an unprompted post would be the bot latching onto noise.
   */
  private async affinityImageHint(chatId?: number): Promise<string | undefined> {
    if (chatId === undefined) return undefined;
    try {
      const interests = await this.storage.topicAffinity.establishedInterests(chatId, 'anime', {
        limit: 3,
      });
      const pick = interests[Math.floor(Math.random() * interests.length)];
      return pick ? `${pick.subject} anime` : undefined;
    } catch (err) {
      log.debug({ err, chatId }, 'affinity image hint unavailable');
      return undefined;
    }
  }

  /** Subjects this chat keeps coming back to, used to bias news ranking. */
  private async affinityTerms(chatId: number): Promise<string[]> {
    try {
      const top = await this.storage.topicAffinity.top(chatId, 8);
      return top.filter((entry) => entry.mentions >= 2).map((entry) => entry.subject);
    } catch (err) {
      log.debug({ err, chatId }, 'affinity terms unavailable');
      return [];
    }
  }

  /** Generate an in-character message via the persona system prompt. `maxChars` caps the output. */
  private async styledLine(
    language: string,
    instruction: string,
    maxChars?: number,
  ): Promise<string> {
    const cap = maxChars ?? this.config.brain.maxReplyChars;
    const system = buildGeneratorSystem({
      botUsername: this.config.env.BOT_USERNAME.replace(/^@/, ''),
      chatName: undefined,
      language,
      modeName: 'Default',
      modeDescription: 'group-native chaos gremlin',
      nsfwEnabled: false,
    });
    try {
      const res = await this.llm.chatCompletion({
        system,
        messages: [{ role: 'user', content: instruction }],
        temperature: 0.95,
        maxTokens: Math.max(500, Math.ceil(cap * 2.5)),
      });
      return trimToSentence(res.text.trim(), cap);
    } catch (err) {
      log.warn({ err }, 'autopost line generation failed');
      return '';
    }
  }
}

function normalizeNewsKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .slice(0, 500);
}

function imageKey(buffer: Buffer): string {
  return `image:${createHash('sha256').update(buffer).digest('hex')}`;
}
