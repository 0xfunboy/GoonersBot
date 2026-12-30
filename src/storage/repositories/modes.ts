import { ObjectId, type Collection, type Db, type WithId } from 'mongodb';
import type { ModeDoc } from '../../domain/entities.js';
import type { BuiltinMode } from '../../config/modes.js';

export interface ModeView {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
  nsfw: boolean;
  isBuiltin?: boolean;
  createdByHandle?: string | null;
  createdAt?: Date;
  updatedByHandle?: string | null;
  updatedAt?: Date | null;
  previousModeId?: string | null;
  activatedByHandle?: string | null;
  activatedAt?: Date | null;
}

const stripModeDecorator = (value: string): string =>
  value
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim()
    .toLowerCase();

export class ModesRepo {
  private readonly col: Collection<ModeDoc>;

  constructor(db: Db) {
    this.col = db.collection<ModeDoc>('modes');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const col = db.collection<ModeDoc>('modes');
    await col.createIndex({ chatId: 1, name: 1 }, { unique: true });
    await col.createIndex({ chatId: 1, isActive: 1 });
  }

  /** Seed built-in modes for a chat (idempotent; never overwrites a customized description). */
  async seedDefaults(chatId: number, modes: BuiltinMode[]): Promise<void> {
    const now = new Date();
    for (const mode of modes) {
      await this.col.updateOne(
        { chatId, name: mode.name },
        {
          $setOnInsert: {
            chatId,
            name: mode.name,
            description: mode.description,
            isBuiltin: true,
            isActive: false,
            nsfw: mode.nsfw ?? false,
            createdByHandle: null,
            createdAt: now,
          },
        },
        { upsert: true },
      );
    }
  }

  private toView(doc: WithId<ModeDoc>): ModeView {
    return {
      id: doc._id.toString(),
      name: doc.name,
      description: doc.description,
      isActive: doc.isActive,
      nsfw: doc.nsfw ?? false,
      isBuiltin: doc.isBuiltin ?? false,
      createdByHandle: doc.createdByHandle ?? null,
      createdAt: doc.createdAt,
      updatedByHandle: doc.updatedByHandle ?? null,
      updatedAt: doc.updatedAt ?? null,
      activatedByHandle: doc.activatedByHandle ?? null,
      activatedAt: doc.activatedAt ?? null,
      previousModeId: doc.previousModeId ?? null,
    };
  }

  async list(chatId: number): Promise<ModeView[]> {
    const docs = await this.col.find({ chatId }).sort({ createdAt: 1 }).toArray();
    return docs.map((d) => this.toView(d));
  }

  /** Match a chat mode by name (exact, emoji-stripped, prefix, then substring). */
  async findByName(chatId: number, query: string): Promise<ModeView | null> {
    const normalized = stripModeDecorator(query);
    if (!normalized) return null;
    const rawLower = query.trim().toLowerCase();
    const docs = await this.col.find({ chatId }).sort({ createdAt: 1 }).toArray();
    const exact = docs.find(
      (d) => d.name.trim().toLowerCase() === rawLower || stripModeDecorator(d.name) === normalized,
    );
    if (exact) return this.toView(exact);
    const prefix = docs.find(
      (d) =>
        d.name.trim().toLowerCase().startsWith(rawLower) ||
        stripModeDecorator(d.name).startsWith(normalized),
    );
    if (prefix) return this.toView(prefix);
    const partial = docs.find((d) => d.name.toLowerCase().includes(rawLower));
    return partial ? this.toView(partial) : null;
  }

  /** Active mode, or the first mode as fallback (mirrors original behaviour). */
  async getActive(chatId: number): Promise<ModeView | null> {
    const active = await this.col.findOne({ chatId, isActive: true });
    if (active) return this.toView(active);
    const first = await this.col.find({ chatId }).sort({ createdAt: 1 }).limit(1).next();
    return first ? this.toView(first) : null;
  }

  async getNameById(chatId: number, modeId: string): Promise<string | null> {
    if (!ObjectId.isValid(modeId)) return null;
    const doc = await this.col.findOne(
      { chatId, _id: new ObjectId(modeId) },
      { projection: { name: 1 } },
    );
    return doc?.name ?? null;
  }

  async setActive(chatId: number, modeId: string, activatedByHandle?: string): Promise<boolean> {
    if (!ObjectId.isValid(modeId)) return false;
    const previous = await this.getActive(chatId);
    if (previous?.id === modeId && previous.isActive) return true;
    const target = new ObjectId(modeId);
    if (!(await this.col.findOne({ chatId, _id: target }, { projection: { _id: 1 } })))
      return false;
    await this.col.updateMany({ chatId, _id: { $ne: target } }, { $set: { isActive: false } });
    const res = await this.col.updateOne(
      { chatId, _id: new ObjectId(modeId) },
      {
        $set: {
          isActive: true,
          previousModeId: previous?.id ?? null,
          activatedAt: new Date(),
          ...(activatedByHandle !== undefined ? { activatedByHandle } : {}),
        },
      },
    );
    return res.matchedCount > 0;
  }

  async delete(chatId: number, modeId: string): Promise<boolean> {
    if (!ObjectId.isValid(modeId)) return false;
    const res = await this.col.deleteOne({ chatId, _id: new ObjectId(modeId) });
    return res.deletedCount > 0;
  }

  /**
   * Add a custom mode. Returns false if a mode with that name already exists in the chat.
   */
  async add(
    chatId: number,
    name: string,
    description: string,
    createdByHandle: string,
    nsfw = false,
  ): Promise<boolean> {
    const existing = await this.col.findOne({ chatId, name });
    if (existing) return false;
    await this.col.insertOne({
      chatId,
      name,
      description,
      isBuiltin: false,
      isActive: false,
      nsfw,
      createdByHandle,
      createdAt: new Date(),
    });
    return true;
  }

  /** Update a custom (non-builtin) mode's instructions and optional NSFW flag. */
  async updateDescription(
    chatId: number,
    modeId: string,
    description: string,
    nsfw?: boolean,
    updatedByHandle?: string,
  ): Promise<boolean> {
    if (!ObjectId.isValid(modeId)) return false;
    const res = await this.col.updateOne(
      { chatId, _id: new ObjectId(modeId), isBuiltin: false },
      {
        $set: {
          description,
          updatedAt: new Date(),
          ...(nsfw !== undefined ? { nsfw } : {}),
          ...(updatedByHandle !== undefined ? { updatedByHandle } : {}),
        },
      },
    );
    return res.matchedCount > 0;
  }

  /** Remove all custom modes added by a user (for data wipe). */
  async deleteByCreator(handle: string): Promise<void> {
    await this.col.deleteMany({ createdByHandle: handle });
  }
}
