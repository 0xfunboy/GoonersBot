import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type { EmailDirection, EmailMessageDoc } from '../../domain/entities.js';

export interface EmailDraft {
  token: string;
  ownerTelegramId: number;
  address: string;
  to: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  expiresAt: Date;
  state: 'draft' | 'unknown' | 'sent' | 'cancelled';
  messageId: string;
}

export type EmailMessageRecord = EmailMessageDoc & { _id: string };

type StoredEmailDoc = EmailMessageDoc & { _id: ObjectId };

function toRecord(doc: StoredEmailDoc): EmailMessageRecord {
  return {
    ...doc,
    _id: doc._id.toString(),
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class EmailsRepo {
  private readonly col: Collection<StoredEmailDoc>;

  private readonly drafts: Collection<EmailDraft>;
  private owner?: number;
  bindOwner(owner: number) {
    if (this.owner !== undefined && this.owner !== owner) throw new Error('Mailbox already bound');
    this.owner = owner;
  }

  constructor(db: Db) {
    this.drafts = db.collection<EmailDraft>('email_drafts');
    this.col = db.collection<StoredEmailDoc>('emails');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const drafts = db.collection<EmailDraft>('email_drafts');
    await drafts.createIndex({ token: 1 }, { unique: true });
    await drafts.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, partialFilterExpression: { state: 'draft' } },
    );
    const col = db.collection<EmailMessageDoc>('emails');
    await col.createIndex({ direction: 1, messageId: 1 }, { unique: true });
    await col.createIndex({ receivedAt: -1 });
    await col.createIndex({ imapUid: 1 });
    await col.createIndex({ auditNotifiedAt: 1, receivedAt: 1 });
  }

  async revokeDrafts(ownerTelegramId: number) {
    await this.drafts.deleteMany({ ownerTelegramId, state: 'draft' });
  }

  async saveDraft(draft: EmailDraft) {
    await this.drafts.insertOne(draft);
  }

  async takeDraft(
    token: string,
    ownerTelegramId: number,
    address: string,
    cancel: boolean,
  ): Promise<EmailDraft | null> {
    const filter = {
      token,
      ownerTelegramId,
      address,
      state: 'draft' as const,
      expiresAt: { $gt: new Date() },
    };
    if (cancel) return this.drafts.findOneAndDelete(filter);
    return this.drafts.findOneAndUpdate(
      filter,
      { $set: { state: 'unknown' } },
      { returnDocument: 'after', writeConcern: { w: 'majority' } },
    );
  }

  async completeDraft(token: string) {
    await this.drafts.updateOne(
      { token, state: 'unknown' },
      { $set: { state: 'sent', text: '', subject: '', to: [] } },
    );
  }

  async claimAudit(direction: EmailDirection, messageId: string) {
    return (
      (
        await this.col.updateOne(
          {
            direction,
            messageId,
            ownerTelegramId: this.owner,
            auditNotifiedAt: null,
            auditClaimedAt: null,
          },
          { $set: { auditClaimedAt: new Date() } },
          { writeConcern: { w: 'majority' } },
        )
      ).modifiedCount === 1
    );
  }
  async releaseAudit(direction: EmailDirection, messageId: string) {
    await this.col.updateOne(
      { direction, messageId, ownerTelegramId: this.owner, auditNotifiedAt: null },
      { $set: { auditClaimedAt: null } },
    );
  }

  async recordIfNew(
    doc: Omit<EmailMessageDoc, 'createdAt'>,
  ): Promise<{ inserted: boolean; record: EmailMessageRecord | null }> {
    if (!this.owner || doc.ownerTelegramId !== this.owner)
      throw new Error('Mailbox owner mismatch');
    const now = new Date();
    const res = await this.col.updateOne(
      { direction: doc.direction, messageId: doc.messageId, ownerTelegramId: this.owner },
      {
        $setOnInsert: {
          ...doc,
          auditNotifiedAt: doc.auditNotifiedAt ?? null,
          createdAt: now,
        },
      },
      { upsert: true },
    );
    const saved = await this.col.findOne({
      direction: doc.direction,
      messageId: doc.messageId,
      ownerTelegramId: this.owner,
    });
    return {
      inserted: res.upsertedCount > 0,
      record: saved ? toRecord(saved) : null,
    };
  }

  async markAuditNotified(direction: EmailDirection, messageId: string): Promise<void> {
    await this.col.updateOne(
      { direction, messageId, ownerTelegramId: this.owner },
      { $set: { auditNotifiedAt: new Date() } },
    );
  }

  async listRecent(limit = 10, direction?: EmailDirection): Promise<EmailMessageRecord[]> {
    const cap = Math.max(1, Math.min(limit, 50));
    const filter: Filter<StoredEmailDoc> = direction ? { direction } : {};
    const docs = await this.col
      .find({ ...filter, ownerTelegramId: this.owner })
      .sort({ receivedAt: -1 })
      .limit(cap)
      .toArray();
    return docs.map(toRecord);
  }

  async search(query: string, limit = 10): Promise<EmailMessageRecord[]> {
    const trimmed = query.trim();
    if (!trimmed) return this.listRecent(limit);
    const cap = Math.max(1, Math.min(limit, 50));
    const re = new RegExp(escapeRegex(trimmed), 'i');
    const docs = await this.col
      .find({
        ownerTelegramId: this.owner,
        $or: [{ subject: re }, { from: re }, { to: re }, { textBody: re }, { snippet: re }],
      })
      .sort({ receivedAt: -1 })
      .limit(cap)
      .toArray();
    return docs.map(toRecord);
  }

  async getById(idOrMessageId: string): Promise<EmailMessageRecord | null> {
    const trimmed = idOrMessageId.trim();
    if (!trimmed) return null;
    if (/^[0-9a-f]{24}$/i.test(trimmed)) {
      const byObjectId = await this.col.findOne({
        _id: new ObjectId(trimmed),
        ownerTelegramId: this.owner,
      });
      if (byObjectId) return toRecord(byObjectId);
    }
    const byMsgId = await this.col.findOne({ messageId: trimmed, ownerTelegramId: this.owner });
    return byMsgId ? toRecord(byMsgId) : null;
  }

  async maxImapUid(): Promise<number | null> {
    const doc = await this.col
      .find({ ownerTelegramId: this.owner, direction: 'inbound', imapUid: { $gte: 0 } })
      .sort({ imapUid: -1 })
      .limit(1)
      .next();
    return typeof doc?.imapUid === 'number' ? doc.imapUid : null;
  }

  async listPendingAudit(limit = 20): Promise<EmailMessageRecord[]> {
    const cap = Math.max(1, Math.min(limit, 50));
    const docs = await this.col
      .find({
        ownerTelegramId: this.owner,
        auditClaimedAt: null,
        $or: [{ auditNotifiedAt: null }, { auditNotifiedAt: { $exists: false } }],
      })
      .sort({ receivedAt: 1 })
      .limit(cap)
      .toArray();
    return docs.map(toRecord);
  }
}
