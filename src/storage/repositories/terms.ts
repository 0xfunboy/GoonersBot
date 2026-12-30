import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { TermsAcceptanceDoc } from '../../domain/entities.js';

/** Increment when the user-facing terms change. A stale acceptance never grants access. */
export const TERMS_VERSION = 1;
export interface Consent extends TermsAcceptanceDoc {
  _id: number;
  revision: number;
  termsVersion: number;
  cleanupPending: boolean;
  origin: 'telegram' | 'migration';
  withoutHistory?: string[];
}

export function assertActor(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid Telegram actor');
}

/** Additive cutover. Never infer consent from an incoming username. */
export class TermsRepo {
  private readonly col: Collection<Consent>;
  constructor(private readonly db: Db) {
    this.col = db.collection<Consent>('actor_consent');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    await db.collection('actor_consent').createIndex({ cleanupPending: 1, updatedAt: 1 });
  }

  async revision(telegramId: number): Promise<number | null> {
    assertActor(telegramId);
    const doc = await this.col.findOne(
      {
        _id: telegramId,
        accepted: true,
        declined: false,
        cleanupPending: false,
        termsVersion: TERMS_VERSION,
      },
      { projection: { revision: 1 } },
    );
    return doc?.revision ?? null;
  }

  async revisions(telegramIds: number[]): Promise<Map<number, number>> {
    const docs = await this.col
      .find(
        {
          _id: { $in: [...new Set(telegramIds)] },
          accepted: true,
          declined: false,
          cleanupPending: false,
          termsVersion: TERMS_VERSION,
        },
        { projection: { revision: 1 } },
      )
      .toArray();
    return new Map(docs.map((doc) => [doc._id, doc.revision]));
  }

  /** The preference and its consent predicate are in the same actor document. */
  async setWithoutHistory(
    telegramId: number,
    chatId: number,
    topicId: number | null,
    enabled: boolean,
  ): Promise<boolean> {
    assertActor(telegramId);
    const key = String(chatId) + '/' + (topicId ?? 0);
    const result = await this.col.updateOne(
      {
        _id: telegramId,
        accepted: true,
        declined: false,
        cleanupPending: false,
        termsVersion: TERMS_VERSION,
      },
      enabled ? { $addToSet: { withoutHistory: key } } : { $pull: { withoutHistory: key } },
    );
    return result.matchedCount === 1;
  }

  async withoutHistory(
    telegramId: number,
    chatId: number,
    topicId: number | null,
  ): Promise<boolean> {
    assertActor(telegramId);
    return Boolean(
      await this.col.findOne(
        { _id: telegramId, withoutHistory: String(chatId) + '/' + (topicId ?? 0) },
        { projection: { _id: 1 } },
      ),
    );
  }

  async hasAccepted(telegramId: number): Promise<boolean> {
    return (await this.revision(telegramId)) !== null;
  }

  async hasDeclined(telegramId: number): Promise<boolean> {
    assertActor(telegramId);
    return Boolean(
      await this.col.findOne({ _id: telegramId, declined: true }, { projection: { _id: 1 } }),
    );
  }

  async accept(handle: string, telegramId: number): Promise<void> {
    assertActor(telegramId);
    try {
      await this.col.updateOne(
        { _id: telegramId, cleanupPending: { $ne: true } },
        [
          {
            $set: {
              handle: { $literal: handle },
              accepted: true,
              declined: false,
              cleanupPending: false,
              termsVersion: TERMS_VERSION,
              updatedAt: new Date(),
              origin: 'telegram',
              revision: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$accepted', true] },
                      { $eq: ['$declined', false] },
                      { $eq: ['$termsVersion', TERMS_VERSION] },
                      { $gt: ['$revision', 0] },
                    ],
                  },
                  '$revision',
                  { $add: [{ $ifNull: ['$revision', 0] }, 1] },
                ],
              },
            },
          },
        ],
        { upsert: true },
      );
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000)
        throw new Error('Consent change blocked during erasure');
      throw error;
    }
  }

  async decline(handle: string, telegramId: number): Promise<number> {
    assertActor(telegramId);
    const result = await this.col.findOneAndUpdate(
      { _id: telegramId },
      {
        $unset: { withoutHistory: '' },
        $set: {
          handle,
          accepted: false,
          declined: true,
          cleanupPending: true,
          termsVersion: TERMS_VERSION,
          updatedAt: new Date(),
          origin: 'telegram',
        },
        $inc: { revision: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!result) throw new Error('Consent revocation was not recorded');
    return result.revision;
  }

  /** Fence historical readers before erasing the evidence used to resolve old aliases. */
  async revokeLegacyAliases(aliases: string[]): Promise<void> {
    if (aliases.length)
      await this.db.collection('terms_acceptance').updateMany(
        {
          handle: { $in: aliases },
          $or: [{ accepted: { $ne: false } }, { declined: { $ne: true } }],
        },
        { $set: { accepted: false, declined: true, updatedAt: new Date() } },
        { collation: { locale: 'en', strength: 2 } },
      );
  }

  async completeErasure(telegramId: number, revision: number, aliases: string[]): Promise<void> {
    // Reconcile once more before releasing the pending marker, including during restore.
    await this.revokeLegacyAliases(aliases);
    await this.col.updateOne(
      { _id: telegramId, revision, declined: true },
      { $set: { cleanupPending: false } },
    );
  }

  async pendingErasures(limit = 100): Promise<Consent[]> {
    return this.col
      .find({ cleanupPending: true, declined: true })
      .sort({ updatedAt: 1 })
      .limit(limit)
      .toArray();
  }

  /** For the offline migration only. Idempotent and strictly insert-only, even for refusals. */
  async importLegacy(telegramId: number, legacy: TermsAcceptanceDoc): Promise<boolean> {
    assertActor(telegramId);
    const declined = legacy.declined === true;
    const result = await this.col.updateOne(
      { _id: telegramId },
      {
        $setOnInsert: {
          handle: legacy.handle,
          updatedAt: legacy.updatedAt,
          declined,
          accepted: !declined && legacy.accepted === true,
          origin: 'migration',
          revision: 1,
          termsVersion: TERMS_VERSION,
          cleanupPending: declined,
        },
      },
      { upsert: true },
    );
    return result.upsertedCount === 1;
  }
}
