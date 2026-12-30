import { describe, expect, it } from 'vitest';
import { KnowledgeRetriever } from '../src/knowledge/knowledgeRetriever.js';
import type { Storage } from '../src/storage/index.js';
import type { KnowledgeDoc } from '../src/storage/repositories/knowledge.js';
import type { Embedder } from '../src/rag/embedder.js';

const docs: KnowledgeDoc[] = [
  {
    key: 'waifu-icons',
    topic: 'Iconic waifus',
    aliases: ['waifu', 'rem', 'zero two', 'makima'],
    text: 'Rem, Zero Two, Makima…',
    tags: ['waifu', 'anime'],
    salience: 0.8,
    updatedAt: new Date(),
  },
  {
    key: 'crypto-degen',
    topic: 'Crypto / degen finance',
    aliases: ['crypto', 'bitcoin', 'hodl', 'dca'],
    text: 'HODL, DCA, rug pulls…',
    tags: ['crypto'],
    salience: 0.6,
    updatedAt: new Date(),
  },
];

const storage = (entries: KnowledgeDoc[]): Storage =>
  ({ knowledge: { listAll: async () => entries } }) as unknown as Storage;

describe('KnowledgeRetriever', () => {
  it('returns only entries that match the message', async () => {
    const r = new KnowledgeRetriever(storage(docs), { enabled: true, maxItems: 2 });
    const hit = await r.retrieve('chi è la tua waifu preferita?', '');
    expect(hit.length).toBe(1);
    expect(hit[0]?.topic).toBe('Iconic waifus');
  });

  it('matches crypto talk and ignores the rest', async () => {
    const r = new KnowledgeRetriever(storage(docs), { enabled: true, maxItems: 2 });
    const hit = await r.retrieve('conviene fare DCA su bitcoin?', '');
    expect(hit.map((h) => h.topic)).toContain('Crypto / degen finance');
    expect(hit.some((h) => h.topic === 'Iconic waifus')).toBe(false);
  });

  it('returns nothing on an unrelated message (no prompt weight)', async () => {
    const r = new KnowledgeRetriever(storage(docs), { enabled: true, maxItems: 2 });
    expect(await r.retrieve('che tempo fa oggi a milano', '')).toEqual([]);
  });

  it('requires an exact topic or alias for explicit project knowledge even with a high embedding score', async () => {
    const explicit: KnowledgeDoc = {
      key: 'project-identity',
      topic: 'GoonersBot project identity',
      aliases: ['goonersbot', 'chi ti ha creato', 'chi è il tuo creatore'],
      text: 'Created by funboy and written in TypeScript.',
      tags: ['project'],
      retrievalPolicy: 'explicit_alias',
      embeddingSpace: { model: 'main', version: '1', dim: 2 },
      embedding: [1, 0],
      salience: 1,
      updatedAt: new Date(),
    };
    const embedder: Embedder = {
      enabled: true,
      embed: async () => [[1, 0]],
      embedBatch: async () => ({
        vectors: [[1, 0]],
        space: { model: 'main', version: '1', dim: 2 },
      }),
    };
    const r = new KnowledgeRetriever(
      storage([explicit]),
      { enabled: true, maxItems: 2, embeddingDim: 2, minScore: 0.3 },
      embedder,
    );

    await expect(r.retrieve('parliamo di una cosa completamente diversa')).resolves.toEqual([]);
    await expect(r.retrieve('chi ti ha creato?')).resolves.toMatchObject([
      { topic: 'GoonersBot project identity', reason: 'explicit alias' },
    ]);
    await expect(r.retrieve('chi e il tuo creatore?')).resolves.toMatchObject([
      { topic: 'GoonersBot project identity', reason: 'explicit alias' },
    ]);
  });

  it('is disabled when configured off', async () => {
    const r = new KnowledgeRetriever(storage(docs), { enabled: false, maxItems: 2 });
    expect(await r.retrieve('waifu', '')).toEqual([]);
  });
});

describe('embedding provenance', () => {
  it('alternates equal dimensions across models and revisions with lexical fallback', async () => {
    const main = { model: 'main', version: '1', dim: 2 };
    let route = main;
    const r = new KnowledgeRetriever(
      storage([
        { ...docs[0]!, embeddingSpace: main, embedding: [1, 0] },
        { ...docs[1]!, embeddingSpace: { ...main, model: 'reserve' }, embedding: [1, 0] },
      ]),
      { enabled: true, maxItems: 2, embeddingDim: 2, minScore: 0 },
      {
        enabled: true,
        embed: async () => [[1, 0]],
        embedBatch: async () => ({ vectors: [[1, 0]], space: route }),
      },
    );
    expect((await r.retrieve('foo bar')).map((x) => x.topic)).toEqual([docs[0]!.topic]);
    route = { ...main, model: 'reserve' };
    expect((await r.retrieve('foo bar')).map((x) => x.topic)).toEqual([docs[1]!.topic]);
    route = { ...main, version: '2' };
    expect(await r.retrieve('foo bar')).toEqual([]);
    expect(await r.retrieve('bitcoin')).toMatchObject([
      { topic: docs[1]!.topic, reason: 'keyword fallback' },
    ]);
  });
  it('aborts a reindex if a fallback changes the coordinate system within the job', async () => {
    const { backfillEmbeddings } = await import('../src/rag/backfill.js');
    let n = 0;
    const fake = {
      memoryItems: { listMissingEmbedding: async () => [{ text: 'abc' }] },
    } as unknown as Storage;
    await expect(
      backfillEmbeddings(
        fake,
        {
          enabled: true,
          embed: async () => [],
          embedBatch: async () => ({
            vectors: [[1, 0]],
            space: { model: n++ === 0 ? 'main' : 'reserve', dim: 2, version: '1' },
          }),
        },
        2,
      ),
    ).rejects.toThrow('route changed');
  });
});
