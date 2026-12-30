import type { Collection, Db, WithId } from 'mongodb';
import type { BanDoc } from '../../domain/entities.js';

/** The receipt identifies this exact legacy sanction. Reusing an alias or extending a ban
 * requires fresh review. A later intentional unban by ID survives a second migration. */
function transferKey(row: WithId<BanDoc>) {
  return { row: row._id, handle: row.handle, from: row.bannedAt, until: row.bannedUntil };
}
interface Transfer {
  _id: ReturnType<typeof transferKey>;
  telegramId: number;
}

export class BansRepo {
  private readonly col: Collection<BanDoc>;

  constructor(private readonly db: Db) {
    this.col = db.collection<BanDoc>('bans');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const col = db.collection<BanDoc>('bans');
    await col.createIndex({ handle: 1 }, { unique: true });
  }

  async *pendingLegacyBans(now = new Date()): AsyncGenerator<WithId<BanDoc>> {
    const receipts = this.db.collection<Transfer>('legacy_ban_transfers');
    for await (const row of this.col.find({ handle: /^@/ }).batchSize(100)) {
      if (row.bannedUntil instanceof Date && row.bannedUntil <= now) continue;
      if (!(await receipts.findOne({ _id: transferKey(row) }, { projection: { _id: 1 } })))
        yield row;
    }
  }

  async hasPendingLegacyBans(): Promise<boolean> {
    for await (const _row of this.pendingLegacyBans()) return true;
    return false;
  }

  /** Only called by the offline migration after checking that the numeric ban covers the row. */
  async recordLegacyTransfer(row: WithId<BanDoc>, telegramId: number): Promise<void> {
    await this.db
      .collection<Transfer>('legacy_ban_transfers')
      .updateOne({ _id: transferKey(row) }, { $setOnInsert: { telegramId } }, { upsert: true });
  }

  /**
   * Ban a user. `seconds <= 0` => permanent ban (bannedUntil = null).
   */
  async ban(handle: string, seconds: number, byHandle: string | null): Promise<void> {
    const now = new Date();
    const bannedUntil = seconds > 0 ? new Date(now.getTime() + seconds * 1000) : null;
    await this.col.updateOne(
      { handle },
      { $set: { handle, bannedAt: now, bannedUntil, bannedByHandle: byHandle } },
      { upsert: true },
    );
  }

  async unban(handle: string): Promise<void> {
    await this.col.deleteOne({ handle });
  }

  /**
   * True if currently banned. Honours expiry (the original ignored bannedUntil) - an expired
   * temporary ban is auto-cleared and reported as not-banned.
   */
  async isBanned(handle: string, now: Date = new Date()): Promise<boolean> {
    const doc = await this.col.findOne({ handle });
    if (!doc) return false;
    if (doc.bannedUntil === null) return true; // permanent
    if (doc.bannedUntil.getTime() > now.getTime()) return true;
    // expired - clean up
    await this.col.deleteOne({ handle, bannedUntil: doc.bannedUntil });
    return false;
  }
}
