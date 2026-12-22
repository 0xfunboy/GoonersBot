import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOffTopicNews, NewsService, parseFeed, rankNews } from '../src/news/newsService.js';
import { AutonomousPoster } from '../src/services/autonomousPoster.js';

const RSS = `<?xml version="1.0"?><rss><channel>
  <item><title>Big thing happened today</title><link>https://ex.com/a</link><description><![CDATA[Some <b>summary</b> here]]></description></item>
  <item><title>Second story</title><link>https://ex.com/b</link><description>Plain &amp; simple</description></item>
</channel></rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
  <entry><title>Atom entry one</title><link href="https://ex.com/atom1" rel="alternate"/><summary>atom summary</summary></entry>
</feed>`;

describe('parseFeed', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('parses RSS items with link + cleaned summary', () => {
    const items = parseFeed(RSS, 'ex.com');
    expect(items.length).toBe(2);
    expect(items[0]?.title).toBe('Big thing happened today');
    expect(items[0]?.link).toBe('https://ex.com/a');
    expect(items[0]?.summary).toBe('Some summary here');
    expect(items[1]?.summary).toBe('Plain & simple');
  });

  it('parses Atom entries with href links', () => {
    const items = parseFeed(ATOM, 'ex.com');
    expect(items.length).toBe(1);
    expect(items[0]?.title).toBe('Atom entry one');
    expect(items[0]?.link).toBe('https://ex.com/atom1');
  });

  it('returns [] on junk', () => {
    expect(parseFeed('not xml at all', 'x')).toEqual([]);
  });

  it('ranks fresh group-themed news above generic headlines', () => {
    const now = Date.UTC(2026, 5, 19, 10, 0, 0);
    const ranked = rankNews(
      [
        {
          title: 'Government announces a routine transport plan',
          link: 'https://ex.com/generic',
          summary: 'A normal policy story with no group angle',
          source: 'generic.example',
          publishedAt: now,
        },
        {
          title: 'New AI model exploited by hackers to generate phishing malware',
          link: 'https://ex.com/ai-cyber',
          summary: 'Security researchers warn about LLM abuse and ransomware payloads',
          source: 'security.example',
          publishedAt: now - 60_000,
        },
      ],
      {
        dynamicTerms: ['LLM', 'malware', 'waifu'],
        lore: ['Gooners talk about cybersecurity, AI models and anime waifu posts'],
      },
    );

    expect(ranked[0]?.link).toBe('https://ex.com/ai-cyber');
    expect(ranked[0]?.matchedTopics).toEqual(expect.arrayContaining(['AI', 'cybersecurity']));
  });

  it('keeps only items from today with a parseable date', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-19T10:00:00Z'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        text: async () => `<?xml version="1.0"?><rss><channel>
          <item><title>Today AI story</title><link>https://ex.com/today</link><pubDate>Fri, 19 Jun 2026 09:00:00 GMT</pubDate></item>
          <item><title>Yesterday AI story</title><link>https://ex.com/yesterday</link><pubDate>Thu, 18 Jun 2026 23:30:00 GMT</pubDate></item>
          <item><title>No date story</title><link>https://ex.com/nodate</link></item>
        </channel></rss>`,
      })),
    );

    const service = new NewsService(['https://feed.example/rss'], 500, 24);
    const items = await service.recent();
    expect(items.map((i) => i.link)).toEqual(['https://ex.com/today']);
  });

  it('drops migration, politics, cronaca, and astrology slop from ranking', () => {
    const now = Date.UTC(2026, 11, 22, 5, 0, 0);
    const items = [
      {
        title: 'Alarmphone, barcone con 60 migranti davanti a Lampedusa',
        link: 'https://ansa.it/lampedusa',
        summary: 'Allarme gommoni nel Canale di Sicilia',
        source: 'ansa.it',
        publishedAt: now,
      },
      {
        title: 'Ok della commissione Bilancio alla manovra e Quota 64',
        link: 'https://ansa.it/manovra',
        summary: 'Il governo accelera sulle elezioni',
        source: 'ansa.it',
        publishedAt: now,
      },
      {
        title: 'Maltempo, frana su un auto parcheggiata',
        link: 'https://repubblica.it/frana',
        summary: 'Allerta meteo in tutta la regione',
        source: 'repubblica.it',
        publishedAt: now,
      },
      {
        title: 'In India, astrology apps have overtaken dating apps with AI',
        link: 'https://techcrunch.com/astrology',
        summary: 'Users ask horoscope bots before Tinder',
        source: 'techcrunch.com',
        publishedAt: now,
      },
      {
        title: 'Denis Villeneuve announces new sci-fi film shot on 70mm',
        link: 'https://indiewire.com/villeneuve',
        summary: 'A major science fiction cinema production',
        source: 'indiewire.com',
        publishedAt: now - 120_000,
      },
      {
        title: 'New 5G optical backbone upgrade doubles fiber datacenter throughput',
        link: 'https://hwupgrade.it/tlc',
        summary: 'Telecom operators deploy faster networking hardware',
        source: 'hwupgrade.it',
        publishedAt: now - 180_000,
      },
      {
        title: 'FromSoftware reveals major expansion for Elden Ring on Steam and PS5',
        link: 'https://eurogamer.net/elden',
        summary: 'New RPG content coming next year',
        source: 'eurogamer.net',
        publishedAt: now - 240_000,
      },
    ];

    expect(isOffTopicNews(items[0]!)).toBe(true);
    expect(isOffTopicNews(items[1]!)).toBe(true);
    expect(isOffTopicNews(items[2]!)).toBe(true);
    expect(isOffTopicNews(items[3]!)).toBe(true);
    expect(isOffTopicNews(items[4]!)).toBe(false);

    const ranked = rankNews(items);
    expect(ranked.map((i) => i.link)).toEqual([
      'https://indiewire.com/villeneuve',
      'https://hwupgrade.it/tlc',
      'https://eurogamer.net/elden',
    ]);
    expect(ranked.flatMap((i) => i.matchedTopics)).toEqual(
      expect.arrayContaining(['cinema/serie TV', 'IT/TLC', 'videogiochi']),
    );
  });

  it('uses the editorial curator LLM to reject slop and select quality stories', async () => {
    const candidates = [
      {
        title: 'Denis Villeneuve prepara un nuovo film sci-fi storico',
        link: 'https://indiewire.com/dune-director',
        summary: 'Produzione epica di fantascienza d autore',
        source: 'indiewire.com',
        score: 5.0,
        matchedTopics: ['cinema/serie TV'],
        matchedTerms: [],
      },
    ];
    const makePoster = (selectedIndex: number | null) => {
      const jsonCompletion = vi.fn(async () => ({
        selectedIndex,
        reason: selectedIndex === null ? 'off-topic slop' : 'quality sci-fi cinema',
      }));
      const chatCompletion = vi.fn(async () => ({
        text: 'Nuovo film sci-fi di Villeneuve: https://indiewire.com/dune-director — stavolta zero compromessi.',
      }));
      return {
        jsonCompletion,
        chatCompletion,
        poster: new AutonomousPoster(
          { jsonCompletion, chatCompletion } as never,
          { enabled: true, ranked: vi.fn(async () => candidates) } as never,
          { enabled: false } as never,
          {
            auto: { autopostImageRatio: 0 },
            brain: { maxReplyChars: 600 },
            env: { BOT_USERNAME: 'GooNeuroBot' },
          } as never,
          {
            autopostHistory: { reserve: vi.fn(async () => true) },
            messages: { getRecent: vi.fn(async () => []) },
            topicAffinity: { top: vi.fn(async () => []) },
          } as never,
          { topLore: vi.fn(async () => []) } as never,
          { reserve: vi.fn(async () => ({ allowed: true })) } as never,
        ),
      };
    };

    const rejected = makePoster(null);
    expect(await rejected.poster.compose('italian', 'news', { chatId: -100 })).toBeNull();
    expect(rejected.chatCompletion).not.toHaveBeenCalled();

    const accepted = makePoster(0);
    const post = await accepted.poster.compose('italian', 'news', { chatId: -100 });
    expect(post?.link).toBe('https://indiewire.com/dune-director');
    expect(post?.text).toContain('Villeneuve');
  });
});
