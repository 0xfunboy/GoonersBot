import type { TermsRepo } from './terms.js';
import type { Collection, Db } from 'mongodb';
import type { MessageDoc } from '../../domain/entities.js';
import type { TranscribedMessage } from '../../domain/types.js';

export interface StoredMessage {
  pendingProjections?: ('lore' | 'social')[];
  consentRevision?: number;
  telegramId?: number | null;
  telegramTopicId?: number | null;
  messageId?: number | null;
  handle: string;
  isBot: boolean;
  replyToMessageId?: number | null;
  replyToHandle?: string | null;
  message: TranscribedMessage;
}

export interface AddMessageMeta {
  telegramTopicId?: number | null;
  messageId?: number | null;
  telegramId?: number | null;
  replyToMessageId?: number | null;
  replyToHandle?: string | null;
  mentionedHandles?: string[];
}

export class MessagesRepo {
  private readonly col: Collection<MessageDoc>;

  constructor(
    db: Db,
    private readonly maxStoredPerChat: number,
    private readonly retentionDays: number,
    private readonly terms?: TermsRepo,
  ) {
    this.col = db.collection<MessageDoc>('messages');
  }

  async ensureIndexes(): Promise<void> {
    await this.col.createIndex({ chatId: 1, timestamp: -1 });
    await this.col.createIndex({ chatId: 1 });
    await this.col.createIndex({ userHandle: 1 });
    await this.col.createIndex({ telegramId: 1, chatId: 1, messageId: 1 });
    await this.col.createIndex({ chatId: 1, telegramTopicId: 1, timestamp: -1, _id: -1 });
    await this.col.createIndex({ chatId: 1, messageId: 1 });
    await this.col.createIndex(
      { chatId: 1, messageId: 1, isBot: 1 },
      {
        name: 'unique_projectable_source',
        unique: true,
        partialFilterExpression: {
          pendingProjections: { $exists: true },
          messageId: { $type: 'number' },
          isBot: false,
        },
      },
    );
    if (this.retentionDays > 0) {
      // TTL index on createdAt - Mongo expires raw history after retentionDays.
      const seconds = this.retentionDays * 24 * 60 * 60;
      await this.recreateTtlIndex(seconds);
    }
  }

  /** Recreate TTL index if expiry changed (Mongo can't modify expireAfterSeconds in place across all versions). */
  private async recreateTtlIndex(seconds: number): Promise<void> {
    const indexes = await this.col.indexes();
    const existing = indexes.find((i) => i.name === 'goonerbot_ttl_createdAt');
    if (existing && existing.expireAfterSeconds !== seconds) {
      await this.col.dropIndex('goonerbot_ttl_createdAt');
    }
    await this.col.createIndex(
      { createdAt: 1 },
      { name: 'goonerbot_ttl_createdAt', expireAfterSeconds: seconds },
    );
  }

  async add(
    chatId: number,
    handle: string,
    isBot: boolean,
    message: TranscribedMessage,
    meta: AddMessageMeta = {},
  ): Promise<void> {
    const now = new Date();
    const actor = !isBot && meta.telegramId ? meta.telegramId : undefined;
    const consentRevision = actor && this.terms ? await this.terms.revision(actor) : undefined;
    if (
      consentRevision === null ||
      (actor &&
        this.terms &&
        (await this.terms.withoutHistory(actor, chatId, meta.telegramTopicId ?? null)))
    )
      return;
    const row: MessageDoc = {
      ...(consentRevision !== undefined ? { consentRevision } : {}),
      ...(!isBot && meta.messageId != null
        ? {
            pendingProjections: (meta.telegramTopicId == null ? ['lore', 'social'] : ['lore']) as (
              | 'lore'
              | 'social'
            )[],
          }
        : {}),
      chatId,
      messageId: meta.messageId ?? null,
      userHandle: handle,
      telegramId: meta.telegramId ?? null,
      telegramTopicId: meta.telegramTopicId ?? null,
      isBot,
      messageText: message.messageText,
      imageDescription: message.imageDescription ?? null,
      voiceDescription: message.voiceDescription ?? null,
      replyToMessageId: meta.replyToMessageId ?? null,
      replyToHandle: meta.replyToHandle ?? null,
      mentionedHandles: meta.mentionedHandles ?? [],
      timestamp: message.timestamp,
      createdAt: now,
    };
    if (row.pendingProjections) {
      await this.col.updateOne(
        { chatId, messageId: row.messageId, isBot: false },
        { $setOnInsert: row },
        { upsert: true },
      );
    } else {
      await this.col.insertOne(row);
    }
    if (actor && this.terms && consentRevision !== (await this.terms.revision(actor))) {
      await this.col.deleteMany({ chatId, telegramId: actor, consentRevision });
      return;
    }
    await this.enforceCap(chatId);
  }

  async markProjected(chatId: number, ids: number[], projection: 'lore' | 'social'): Promise<void> {
    if (!ids.length) return;
    await this.col.updateMany(
      { chatId, isBot: false, messageId: { $in: ids }, pendingProjections: { $exists: true } },
      [
        {
          $set: {
            pendingProjections: {
              $setDifference: [
                { $ifNull: ['$pendingProjections', ['lore', 'social']] },
                [projection],
              ],
            },
          },
        },
      ],
    );
  }

  /** Source and consent must still exist when a long-running extraction is ready to commit. */
  async allowedForMining(messages: StoredMessage[]): Promise<StoredMessage[]> {
    if (!this.terms) return messages;
    const ids = messages.flatMap((m) => (!m.isBot && m.telegramId ? [m.telegramId] : []));
    const epochs = await this.terms.revisions(ids);
    return messages.filter(
      (m) =>
        m.isBot ||
        (m.telegramId &&
          epochs.has(m.telegramId) &&
          (m.consentRevision === undefined || epochs.get(m.telegramId) === m.consentRevision)),
    );
  }

  async requireMiningConsent(chatId: number, messages: StoredMessage[]): Promise<void> {
    if ((await this.allowedForMining(messages)).length !== messages.length)
      throw new Error('Memory source consent revoked');
    const ids = [
      ...new Set(messages.flatMap((m) => (!m.isBot && m.messageId != null ? [m.messageId] : []))),
    ];
    if (!ids.length) return;
    const seen = await this.col.distinct('messageId', {
      chatId,
      isBot: false,
      messageId: { $in: ids },
    });
    if (seen.length !== ids.length) throw new Error('Memory source no longer retained');
  }

  /** Trim a chat's stored messages to the configured cap (delete oldest). */
  private async enforceCap(chatId: number): Promise<void> {
    if (this.maxStoredPerChat <= 0) return;
    const count = await this.col.countDocuments({ chatId });
    if (count <= this.maxStoredPerChat) return;
    const toDelete = count - this.maxStoredPerChat;
    const oldest = await this.col
      .find({ chatId }, { projection: { _id: 1 } })
      .sort({ timestamp: 1, _id: 1 })
      .limit(toDelete)
      .toArray();
    if (oldest.length > 0) {
      await this.col.deleteMany({ _id: { $in: oldest.map((d) => d._id) } });
    }
  }

  /** Return the last N messages in chronological order. */
  async getRecent(
    chatId: number,
    limit: number,
    telegramTopicId?: number | null,
  ): Promise<StoredMessage[]> {
    const docs = await this.col
      .find({ chatId, ...(telegramTopicId !== undefined ? { telegramTopicId } : {}) })
      .sort({ timestamp: -1, _id: -1 })
      .limit(limit)
      .toArray();
    return docs.reverse().map((d) => this.toStored(d));
  }

  private toStored(d: MessageDoc): StoredMessage {
    return {
      ...(d.pendingProjections ? { pendingProjections: d.pendingProjections } : {}),
      ...(d.consentRevision !== undefined ? { consentRevision: d.consentRevision } : {}),
      messageId: d.messageId ?? null,
      telegramId: d.telegramId ?? null,
      telegramTopicId: d.telegramTopicId ?? null,
      handle: d.userHandle,
      isBot: d.isBot,
      replyToMessageId: d.replyToMessageId ?? null,
      replyToHandle: d.replyToHandle ?? null,
      message: {
        messageText: d.messageText,
        timestamp: d.timestamp,
        imageDescription: d.imageDescription ?? null,
        voiceDescription: d.voiceDescription ?? null,
      },
    };
  }

  /**
   * Window around a specific message id: `before` messages before it, the message itself, and
   * `after` messages after it (chronological). Falls back to recent if the id isn't stored.
   */
  async getWindowAroundMessage(
    chatId: number,
    messageId: number,
    before: number,
    after: number,
    telegramTopicId?: number | null,
  ): Promise<StoredMessage[]> {
    const topic = telegramTopicId !== undefined ? { telegramTopicId } : {};
    const center = await this.col.findOne({ chatId, messageId, ...topic });
    if (!center) return this.getRecent(chatId, before + after + 1, telegramTopicId);
    const beforeDocs = await this.col
      .find({ chatId, ...topic, timestamp: { $lte: center.timestamp } })
      .sort({ timestamp: -1, _id: -1 })
      .limit(before + 1)
      .toArray();
    const afterDocs = await this.col
      .find({ chatId, ...topic, timestamp: { $gt: center.timestamp } })
      .sort({ timestamp: 1, _id: 1 })
      .limit(after)
      .toArray();
    return [...beforeDocs.reverse(), ...afterDocs].map((d) => this.toStored(d));
  }

  /** Find a stored message by its Telegram message id. */
  async findByMessageId(
    chatId: number,
    messageId: number,
    telegramTopicId?: number | null,
  ): Promise<StoredMessage | null> {
    const doc = await this.col.findOne({
      chatId,
      messageId,
      ...(telegramTopicId !== undefined ? { telegramTopicId } : {}),
    });
    return doc ? this.toStored(doc) : null;
  }

  /** Most recent stored message, or null. */
  async getLatest(chatId: number, telegramTopicId?: number | null): Promise<StoredMessage | null> {
    const doc = await this.col.findOne(
      { chatId, ...(telegramTopicId !== undefined ? { telegramTopicId } : {}) },
      { sort: { timestamp: -1, _id: -1 } },
    );
    return doc ? this.toStored(doc) : null;
  }

  /** Messages strictly after `since` (chronological), capped at `limit`. */
  async getMessagesSince(chatId: number, since: Date, limit: number): Promise<StoredMessage[]> {
    const docs = await this.col
      .find({ chatId, timestamp: { $gt: since } })
      .sort({ timestamp: 1, _id: 1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => this.toStored(d));
  }

  async reset(chatId: number): Promise<void> {
    await this.col.deleteMany({ chatId });
  }

  async deleteByUser(handle: string, telegramId: number): Promise<void> {
    await this.col.deleteMany({ userHandle: handle, telegramId: { $in: [null, telegramId] } });
  }

  /** Manual retention sweep (in case TTL is disabled or for immediate cleanup). */
  async purgeOlderThan(date: Date): Promise<number> {
    const res = await this.col.deleteMany({ createdAt: { $lt: date } });
    return res.deletedCount;
  }
}
