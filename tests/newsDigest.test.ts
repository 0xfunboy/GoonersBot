import { beforeEach, describe, expect, it, vi } from 'vitest';
import { editorialCandidates } from '../src/news/preferences.js';
import { AutonomousPoster, publishOnce } from '../src/services/autonomousPoster.js';
import { AutopostHistoryRepo } from '../src/storage/repositories/autopostHistory.js';
import { TermsRepo } from '../src/storage/repositories/terms.js';
import { newsCommand } from '../src/telegram/handlers/commands/news.js';
import { useIsolatedMongo } from './isolatedMongo.js';

describe('conservative editorial groups', () => {
  it('keeps the first eligible ranked variant, including variants with a trailing publisher', () => {
    const title = 'Nvidia presenta il nuovo chip dedicato ai portatili';
    const winner = { title, source: 'Test' };
    const next = { title: 'Nvidia presenta il nuovo chip dedicato ai server' };
    expect(
      editorialCandidates(
        [
          { title, summary: 'Trading' },
          winner,
          {
            title: 'Video: NVIDIA presenta nuovo chip dedicato ai portatili | Fonte',
            source: 'Fonte',
          },
          next,
        ],
        ['trading'],
      ),
    ).toEqual([winner, next]);
  });

  it.each([
    ['+3,2%', '−3,2%'],
    ['- 3,2%', '3,2%'],
    ['2.1', '2.2'],
    ['12/04/2027', '04/12/2027'],
    ['12 maggio', '12 giugno'],
    ['oggi', 'domani'],
    ['non confermato', 'confermato'],
    ['vero?', 'vero'],
    ['A compra B', 'B compra A'],
  ])('does not merge %s and %s', (left, right) => {
    const items = [left, right].map((detail) => ({
      title: 'Conferenza sui nuovi chip di Nvidia: ' + detail,
    }));
    expect(editorialCandidates(items)).toEqual(items);
  });

  it('protects conflicting snippets even with the same headline', () => {
    const items = [
      'Disponibile il 3 maggio',
      'Disponibile il 5 maggio',
      'Non disponibile il 3 maggio',
    ].map((summary) => ({ title: 'Una nuova scheda video per Linux', summary }));
    expect(editorialCandidates(items)).toEqual(items);
  });
});

it('carries the published headline and actual Telegram topic through the receipt', async () => {
  const title = 'Novità per il kernel Linux 7.2';
  const history = {
    reserve: vi.fn(async () => true),
    begin: vi.fn(async () => true),
    sent: vi.fn(async () => undefined),
  };
  const poster = new AutonomousPoster(
    { chatCompletion: async () => ({ text: 'Eccolo!' }) } as never,
    {
      enabled: true,
      ranked: async () => [
        { title, link: 'https://example.test/1', score: 1, matchedTopics: [], matchedTerms: [] },
      ],
    } as never,
    { enabled: false } as never,
    { env: { BOT_USERNAME: '@test' }, brain: { maxReplyChars: 500 } } as never,
    { autopostHistory: history } as never,
    {} as never,
    { reserve: async () => ({ allowed: true }) } as never,
  );
  const post = await poster.compose('it', 'news', { chatId: -123 });
  expect(history.sent).not.toHaveBeenCalled();
  await publishOnce(post?.delivery, async () => ({ message_id: 12, message_thread_id: 7 }));
  expect(history.sent).toHaveBeenCalledWith(
    -123,
    'news:https://example.test/1',
    expect.any(String),
    12,
    { telegramTopicId: 7, title },
  );
});

it('does not call providers for a digest, and rejects DMs and private sessions', async () => {
  const invoke = (context: object) =>
    newsCommand.handle({ args: ['novità'], context, services: {} } as never);
  expect((await invoke({ isGroup: false }))?.rawText).toContain('gruppo');
  expect((await invoke({ isGroup: true, withoutHistory: true }))?.text).toBe('session_blocked');
});

describe.skipIf(!process.env['GOONEURO_TEST_MONGOD'])('news receipts in isolated Mongo', () => {
  const getDb = useIsolatedMongo();
  const chatId = -10012345;
  let history: AutopostHistoryRepo;
  let terms: TermsRepo;
  beforeEach(async () => {
    const db = getDb();
    await db.collection('autopost_history').deleteMany({});
    await AutopostHistoryRepo.ensureIndexes(db);
    history = new AutopostHistoryRepo(db);
    terms = new TermsRepo(db);
    await terms.accept('@first', 10);
    await terms.accept('@second', 20);
  });

  const visit = (threadId?: number, telegramId = 10) =>
    newsCommand.handle({
      args: ['novita'],
      person: { telegramId },
      context: { chatId, threadId, isGroup: true },
      services: { storage: { autopostHistory: history, terms } },
    } as never);

  async function publish(
    id: number,
    title: string,
    telegramTopicId: number | null = null,
    group = chatId,
  ) {
    const key = 'news:' + id;
    expect(await history.reserve(group, 'news', key, key)).toBe(true);
    expect(await history.begin(group, key, key)).toBe(true);
    await history.sent(group, key, key, id, { title, telegramTopicId });
  }

  it('matches only confirmed news scoped to the real topic and group, and advances after successful delivery', async () => {
    await publish(1, 'Generale');
    await publish(2, 'Titolo <b> & c', 7);
    await publish(3, 'Altro tema', 8);
    await publish(4, 'Altro gruppo', 7, -100654321);
    const fake = {
      chatId,
      state: 'sent',
      kind: 'news',
      sentAt: new Date(),
      messageId: 7,
      title: 'invisibile',
    };
    await getDb()
      .collection('autopost_history')
      .insertMany([
        { ...fake, dedupeKey: 'legacy' },
        { ...fake, telegramTopicId: 7, dedupeKey: 'image', kind: 'image' },
        { ...fake, telegramTopicId: 7, dedupeKey: 'uncertain', state: 'uncertain' },
        { ...fake, telegramTopicId: 7, dedupeKey: 'reserved', state: 'reserved' },
      ]);
    const first = await visit(7);
    expect(first?.rawText).toContain('https://t.me/c/12345/7/2');
    expect(first?.rawText).toContain('Titolo &lt;b&gt; &amp; c');
    expect(first?.rawText).not.toMatch(/invisibile|Generale|Altro/);
    await first?.onSentMessageIds?.([]);
    expect((await visit(7))?.rawText).toEqual(first?.rawText);
    await first?.onSentMessageIds?.([100]);
    expect((await visit(7))?.rawText).toContain('Nessuna nuova');
    expect((await visit(7, 20))?.rawText).toEqual(first?.rawText);
    expect((await visit(8))?.rawText).toContain('Altro tema');
    const general = await visit();
    expect(general?.rawText).toContain('Generale');
    expect(general?.rawText).not.toMatch(/invisibile|Titolo|Altro/);
    await terms.decline('@first', 10);
    expect(await visit(7)).toBeNull();
    await terms.completeErasure(10, 2, []);
    await terms.accept('@renamed', 10);
    expect((await visit(7))?.rawText).toEqual(first?.rawText);
  });

  it('paginates tied timestamps, including an empty first visit, and rejects stale acknowledgements', async () => {
    const check = () => history.newsSinceVisit(chatId, null, 11, 1);
    const empty = await check();
    empty.acknowledge();
    for (let id = 1; id <= 7; ++id) await publish(id, 'Articolo ' + id);
    await getDb()
      .collection('autopost_history')
      .updateMany({ chatId }, { $set: { sentAt: new Date() } });
    const page = await check();
    expect(page.items.map((row) => row.messageId)).toEqual([1, 2, 3, 4, 5]);
    expect(page.more).toBe(true);
    page.acknowledge();
    const next = await check();
    expect(next.items.map((row) => row.messageId)).toEqual([6, 7]);
    expect(next.more).toBe(false);
    next.acknowledge();
    page.acknowledge();
    expect((await check()).items).toEqual([]);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001);
    try {
      expect((await check()).items.map((row) => row.messageId)).toEqual([3, 4, 5, 6, 7]);
    } finally {
      now.mockRestore();
    }
  });
});
