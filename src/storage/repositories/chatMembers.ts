import type { Collection, Db } from 'mongodb';
import type { ChatMemberDoc } from '../../domain/entities.js';
import type { Person } from '../../domain/types.js';

export class ChatMembersRepo {
  private readonly col: Collection<ChatMemberDoc>;

  constructor(private readonly db: Db) {
    this.col = db.collection<ChatMemberDoc>('chat_members');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const col = db.collection<ChatMemberDoc>('chat_members');
    await col.createIndex({ chatId: 1, handle: 1 }, { unique: true });
    await col.createIndex({ chatId: 1 });
    await col.createIndex({ chatId: 1, telegramId: 1, lastSeenAt: -1 });
  }

  async touch(chatId: number, person: Person): Promise<void> {
    await this.col.updateOne(
      { chatId, handle: person.userHandle },
      {
        $setOnInsert: { chatId, handle: person.userHandle },
        $set: { telegramId: person.telegramId, lastSeenAt: new Date() },
        $inc: { messageCount: 1 },
      },
      { upsert: true },
    );
  }

  /** One stable ID per batch entry. A failed batch can replay with minimum counts. */
  async migratePresence(
    chatId: number,
    write: (member: ChatMemberDoc) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    const checkpoints = this.db.collection<{ _id: string; after?: number; done?: boolean }>(
      'maintenance_checkpoints',
    );
    const key = { _id: 'stable-presence-v2:' + chatId };
    const checkpoint = await checkpoints.findOne(key);
    if (checkpoint?.done) return;
    const cursor = this.col.aggregate<ChatMemberDoc>(
      [
        { $match: { chatId, telegramId: { $gt: checkpoint?.after ?? 0 } } },
        { $sort: { telegramId: 1, lastSeenAt: -1 } },
        {
          $group: {
            _id: '$telegramId',
            telegramId: { $first: '$telegramId' },
            handle: { $first: '$handle' },
            lastSeenAt: { $first: '$lastSeenAt' },
            messageCount: { $sum: { $max: ['$messageCount', 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ],
      { batchSize: 100, allowDiskUse: true },
    );
    let count = 0;
    for await (const member of cursor) {
      if (signal.aborted) return;
      if (!Number.isSafeInteger(member.telegramId)) continue;
      await write({ ...member, chatId });
      if (++count % 100 === 0)
        await checkpoints.updateOne(key, { $max: { after: member.telegramId } }, { upsert: true });
    }
    if (!signal.aborted)
      await checkpoints.updateOne(key, { $set: { done: true } }, { upsert: true });
  }

  async listHandles(chatId: number): Promise<string[]> {
    const docs = await this.col.find({ chatId }, { projection: { handle: 1 } }).toArray();
    return docs.map((d) => d.handle);
  }

  async listMembers(chatId: number): Promise<ChatMemberDoc[]> {
    return this.col.find({ chatId }).sort({ messageCount: -1, lastSeenAt: -1 }).toArray();
  }
}
