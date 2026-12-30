import type { EmbeddingSpace } from '../../rag/types.js';
import type { Collection, Db } from 'mongodb';

/**
 * A curated knowledge entry (nerd/anime/manga/IT/TV culture, …). Retrieved on-demand by keyword
 * overlap, so it only ever enters a prompt when relevant - keeping the character complex but not
 * monothematic and not inflating prompt size.
 */
export interface KnowledgeDoc {
  /** stable key for upserts (kebab-case) */
  key: string;
  topic: string;
  /** alternate names / search terms that should match this entry */
  aliases: string[];
  text: string;
  tags: string[];
  /** Semantic entries may match embeddings; explicit entries require a topic/alias keyword hit. */
  retrievalPolicy?: 'semantic' | 'explicit_alias';
  embedding?: number[];
  embeddingSpace?: EmbeddingSpace;
  /** 0..1 - baseline importance when keyword scores tie */
  salience: number;
  updatedAt: Date;
}

export class KnowledgeRepo {
  private readonly col: Collection<KnowledgeDoc>;

  constructor(db: Db) {
    this.col = db.collection<KnowledgeDoc>('knowledge');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const col = db.collection<KnowledgeDoc>('knowledge');
    await col.createIndex({ key: 1 }, { unique: true });
    await col.createIndex({
      'embeddingSpace.model': 1,
      'embeddingSpace.version': 1,
      'embeddingSpace.dim': 1,
      key: 1,
    });
  }

  async count(): Promise<number> {
    return this.col.countDocuments();
  }

  async listAll(limit = 1000): Promise<KnowledgeDoc[]> {
    return this.col.find({}).limit(limit).toArray();
  }

  /** Idempotent bulk upsert by key (used to seed/refresh the curated set). */
  async upsertMany(entries: Omit<KnowledgeDoc, 'updatedAt'>[]): Promise<void> {
    if (entries.length === 0) return;
    const now = new Date();
    await this.col.bulkWrite(
      entries.map((e) => {
        const sameSource = {
          $and: (['topic', 'aliases', 'tags', 'text'] as const).map((field) => ({
            $eq: ['$' + field, { $literal: e[field] }],
          })),
        };
        return {
          updateOne: {
            filter: { key: e.key },
            update: [
              {
                $set: {
                  embedding: { $cond: [sameSource, '$embedding', '$$REMOVE'] },
                  embeddingSpace: { $cond: [sameSource, '$embeddingSpace', '$$REMOVE'] },
                  key: { $literal: e.key },
                  topic: { $literal: e.topic },
                  aliases: { $literal: e.aliases },
                  text: { $literal: e.text },
                  tags: { $literal: e.tags },
                  retrievalPolicy: e.retrievalPolicy ?? 'semantic',
                  salience: e.salience,
                  updatedAt: now,
                },
              },
            ],
            upsert: true,
          },
        };
      }),
    );
  }

  async listMissingEmbedding(space: EmbeddingSpace, limit = 500): Promise<KnowledgeDoc[]> {
    return this.col
      .find({
        $or: [
          { 'embeddingSpace.model': { $ne: space.model } },
          { 'embeddingSpace.version': { $ne: space.version } },
          { 'embeddingSpace.dim': { $ne: space.dim } },
          { embedding: { $not: { $size: space.dim } } },
        ],
      })
      .sort({ key: 1 })
      .limit(limit)
      .toArray();
  }

  async setEmbedding(
    source: KnowledgeDoc,
    embedding: number[],
    space: EmbeddingSpace,
  ): Promise<boolean> {
    if (
      !space.model ||
      !space.version ||
      embedding.length !== space.dim ||
      !embedding.every(Number.isFinite)
    )
      return false;
    const { key, topic, text, aliases, tags } = source;
    const result = await this.col.updateOne(
      { key, topic, text, aliases, tags },
      { $set: { embedding, embeddingSpace: space, updatedAt: new Date() } },
    );
    return result.matchedCount === 1;
  }
}
