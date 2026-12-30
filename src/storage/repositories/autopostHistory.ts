import type { Collection, Db } from 'mongodb';
import type { AutopostHistoryDoc } from '../../domain/entities.js';

interface NewsPublication {
  telegramTopicId: number | null;
  title: string;
}

interface Receipt extends AutopostHistoryDoc, Partial<NewsPublication> {
  sentAt?: Date;
}

interface Position {
  sentAt: Date;
  messageId: number;
}

interface Cursor extends Position {
  expires: number;
}

const pageSize = 5;
const maxReaders = 4096;
const bookmarkLifetime = 24 * 60 * 60 * 1000;

/**
 * Durable, per-chat de-duplication for autonomous posts. A unique insert is the reservation,
 * so concurrent scheduler ticks cannot select and send the same item twice.
 */
export class AutopostHistoryRepo {
  private readonly col: Collection<Receipt>;
  // Only an ephemeral high-water mark, never a list of articles read by a person.
  private readonly bookmarks = new Map<string, Cursor>();

  constructor(db: Db) {
    this.col = db.collection<Receipt>('autopost_history');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const col = db.collection<AutopostHistoryDoc>('autopost_history');
    await col.createIndex({ chatId: 1, dedupeKey: 1 }, { unique: true });
    await col.createIndex({ createdAt: 1 });
    await col.createIndex(
      { chatId: 1, telegramTopicId: 1, sentAt: 1, messageId: 1 },
      { partialFilterExpression: { kind: 'news', state: 'sent', sentAt: { $type: 'date' } } },
    );
  }

  async reserve(
    chatId: number,
    kind: AutopostHistoryDoc['kind'],
    dedupeKey: string,
    ticket?: string,
  ): Promise<boolean> {
    try {
      const now = new Date();
      if (ticket) {
        // Unique upsert reclaims only an expired, never-dispatched reservation.
        await this.col.updateOne(
          { chatId, dedupeKey, state: 'reserved', expiresAt: { $lte: now } },
          {
            $set: {
              chatId,
              kind,
              dedupeKey,
              createdAt: now,
              ticket,
              state: 'reserved',
              expiresAt: new Date(now.getTime() + 300_000),
            },
          },
          { upsert: true },
        );
      } else {
        await this.col.insertOne({ chatId, kind, dedupeKey, createdAt: now });
      }
      return true;
    } catch (err) {
      if (isDuplicateKey(err)) return false;
      throw err;
    }
  }
  async begin(chatId: number, dedupeKey: string, ticket: string): Promise<boolean> {
    const result = await this.col.updateOne(
      { chatId, dedupeKey, ticket, state: 'reserved', expiresAt: { $gt: new Date() } },
      { $set: { state: 'uncertain' }, $unset: { expiresAt: '' } },
      { writeConcern: { w: 'majority' } },
    );
    return result.modifiedCount === 1;
  }
  async sent(
    chatId: number,
    dedupeKey: string,
    ticket: string,
    messageId: number,
    news?: NewsPublication,
  ) {
    const metadata =
      chatId < 0 && news
        ? {
            telegramTopicId: news.telegramTopicId,
            title: Array.from(news.title.replace(/\s+/gu, ' ').trim()).slice(0, 240).join(''),
          }
        : undefined;
    const result = await this.col.updateOne(
      { chatId, dedupeKey, ticket, state: 'uncertain' },
      {
        $set: { state: 'sent', messageId, ...metadata },
        ...(metadata ? { $currentDate: { sentAt: true } } : {}),
      },
    );
    if (!result.matchedCount) throw new Error('autopost receipt lost ownership');
  }

  /** Show the latest page on first visit, then walk forward without skipping a backlog.
   * Legacy receipts have no reliable topic. A missing field must never match General. */
  async newsSinceVisit(
    chatId: number,
    telegramTopicId: number | null,
    actorId: number,
    consentRevision: number,
  ) {
    const key = [chatId, telegramTopicId ?? 'general', actorId, consentRevision].join('/');
    const now = Date.now();
    for (const [reader, entry] of this.bookmarks) {
      if (entry.expires > now) break;
      this.bookmarks.delete(reader);
    }
    const cursor = this.bookmarks.get(key);
    const order = cursor ? 1 : -1;
    const rows = await this.col
      .find<Position & { title: string }>(
        {
          chatId,
          kind: 'news',
          state: 'sent',
          telegramTopicId: { $exists: true, $eq: telegramTopicId },
          sentAt: { $type: 'date' },
          title: { $type: 'string', $ne: '' },
          messageId: { $gt: 0 },
          ...(cursor
            ? {
                $or: [
                  { sentAt: { $gt: cursor.sentAt } },
                  { sentAt: cursor.sentAt, messageId: { $gt: cursor.messageId } },
                ],
              }
            : {}),
        },
        { projection: { _id: 0, messageId: 1, title: 1, sentAt: 1 } },
      )
      .sort({ sentAt: order, messageId: order })
      .limit(pageSize + 1)
      .toArray();
    const items = rows.slice(0, pageSize);
    if (!cursor) items.reverse();
    // An empty first page is still a visit. Keep all future rows, even if >5 arrive before return.
    const last = items.at(-1) ?? cursor ?? { sentAt: new Date(0), messageId: 0 };
    return {
      items,
      firstVisit: !cursor,
      more: Boolean(cursor && rows.length > pageSize),
      acknowledge: () => {
        const current = this.bookmarks.get(key);
        if (
          current &&
          (current.sentAt > last.sentAt ||
            (+current.sentAt === +last.sentAt && current.messageId > last.messageId))
        )
          return;
        this.bookmarks.delete(key);
        if (this.bookmarks.size >= maxReaders)
          this.bookmarks.delete(this.bookmarks.keys().next().value!);
        this.bookmarks.set(key, {
          sentAt: last.sentAt,
          messageId: last.messageId,
          expires: Date.now() + bookmarkLifetime,
        });
      },
    };
  }
  async release(chatId: number, dedupeKey: string, ticket: string, dispatched: boolean) {
    await this.col.deleteOne({
      chatId,
      dedupeKey,
      ticket,
      state: dispatched ? 'uncertain' : 'reserved',
    });
  }
}

function isDuplicateKey(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 11000;
}
