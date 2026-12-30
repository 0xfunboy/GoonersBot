import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { UserDoc } from '../../domain/entities.js';
import type { Person } from '../../domain/types.js';
import { fallbackHandle, isFallbackHandle } from '../../utils/handles.js';
import { assertActor } from './terms.js';

interface Identity extends UserDoc {
  _id: number;
  revision: number;
  aliases: Array<{ handle: string; from: Date; until: Date | null }>;
}

interface AliasOwner {
  _id: string;
  ownerId: number;
  ambiguous: boolean;
}

const insensitive = { locale: 'en', strength: 2 };
/** A legacy alias is eligible for automatic association only with one distinct, valid id. */
export function uniqueActor(ids: readonly unknown[]): number | null {
  const unique = new Set(ids);
  const id = ids[0];
  return unique.size === 1 && typeof id === 'number' && Number.isSafeInteger(id) && id > 0
    ? id
    : null;
}

export class UsersRepo {
  private readonly actors: Collection<Identity>;
  private readonly legacy: Collection<UserDoc>;
  private readonly names: Collection<AliasOwner>;
  constructor(private readonly db: Db) {
    this.actors = db.collection<Identity>('actor_profiles');
    this.legacy = db.collection<UserDoc>('users');
    this.names = db.collection<AliasOwner>('actor_aliases');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    await db.collection('actor_profiles').createIndex({ handle: 1 }, { collation: insensitive });
    await db.collection('actor_aliases').createIndex({ ownerId: 1 });
    await db.collection('users').createIndex({ telegramId: 1 });
    await db
      .collection('users')
      .createIndex({ handle: 1 }, { name: 'users_handle_ci', collation: insensitive });
    await db
      .collection('chat_members')
      .createIndex({ handle: 1 }, { name: 'chat_members_handle_ci', collation: insensitive });
    await db
      .collection('messages')
      .createIndex({ userHandle: 1 }, { name: 'messages_handle_ci', collation: insensitive });
  }

  /** Include independent observations to detect overwritten usernames in old deployments. */
  async evidence(handle: string): Promise<number[]> {
    const [users, members, messages, owner] = await Promise.all([
      this.legacy.distinct('telegramId', { handle }, { collation: insensitive }),
      this.db
        .collection('chat_members')
        .distinct('telegramId', { handle }, { collation: insensitive }),
      this.db
        .collection('messages')
        .distinct(
          'telegramId',
          { userHandle: handle, telegramId: { $ne: null } },
          { collation: insensitive },
        ),
      this.names.findOne({ _id: handle.toLowerCase() }),
    ]);
    return [
      ...users,
      ...members,
      ...messages,
      ...(owner ? [owner.ownerId, ...(owner.ambiguous ? [0] : [])] : []),
    ];
  }

  /** Reserve a legacy storage name once. Reused names never reassign their original rows.
   * Reserve generated fallbacks too, since an actual old Telegram name may look synthetic.
   */
  private async storageHandle(person: Person): Promise<string> {
    const fallback = fallbackHandle(person.telegramId);
    const key = person.userHandle.toLowerCase();
    const reserved = isFallbackHandle(key) || /^@tgid_\d+_\d+$/.test(key);
    if (!reserved && (await this.reserveAlias(key, person.telegramId))) return person.userHandle;
    if (await this.reserveAlias(fallback, person.telegramId)) return fallback;
    for (let i = 1; i <= 8; i++) {
      const candidate = '@tgid_' + person.telegramId + '_' + i;
      if (await this.reserveAlias(candidate, person.telegramId)) return candidate;
    }
    throw new Error('No safe storage alias');
  }

  private async reserveAlias(key: string, telegramId: number): Promise<boolean> {
    let owner = await this.names.findOne({ _id: key });
    if (!owner) {
      const ids = await this.evidence(key);
      const old = ids.length ? uniqueActor(ids) : telegramId;
      try {
        owner = await this.names.findOneAndUpdate(
          { _id: key },
          { $setOnInsert: { ownerId: old ?? 0, ambiguous: old === null } },
          { upsert: true, returnDocument: 'after' },
        );
      } catch (error) {
        if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
        owner = await this.names.findOne({ _id: key });
      }
    }
    if (!owner || owner.ownerId !== telegramId) {
      if (owner && !owner.ambiguous)
        await this.names.updateOne({ _id: key }, { $set: { ambiguous: true } });
      return false;
    }
    return true;
  }

  async upsertFromPerson(person: Person): Promise<string> {
    assertActor(person.telegramId);
    const handle = await this.storageHandle(person);
    for (let i = 0; i < 8; i++) {
      const prev = await this.actors.findOne({ _id: person.telegramId });
      const now = new Date();
      const aliases = prev?.aliases ?? [];
      if (prev?.handle !== handle) {
        const last = aliases.at(-1);
        if (last) last.until = now;
        aliases.push({ handle, from: now, until: null });
      }
      const fields = {
        handle,
        telegramId: person.telegramId,
        firstName: person.firstName ?? null,
        lastName: person.lastName ?? null,
        isPremium: person.isPremium ?? false,
        updatedAt: now,
        aliases,
      };
      try {
        const result = await this.actors.updateOne(
          {
            _id: person.telegramId,
            ...(prev ? { revision: prev.revision } : { revision: { $exists: false } }),
          },
          { $set: fields, $inc: { revision: 1 }, $setOnInsert: { createdAt: now } },
          { upsert: !prev },
        );
        if (result.matchedCount || result.upsertedCount) return handle;
      } catch (error) {
        if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
      }
    }
    throw new Error('Identity write contention');
  }

  getByHandle(handle: string): Promise<UserDoc | null> {
    return this.findByHandle(handle);
  }

  async findByHandle(handle: string): Promise<UserDoc | null> {
    const owner = await this.names.findOne({ _id: handle.toLowerCase() });
    const id = owner
      ? owner.ambiguous
        ? null
        : owner.ownerId
      : uniqueActor(await this.evidence(handle));
    if (!id) return null;
    const current = await this.getByTelegramId(id);
    return current?.handle.toLowerCase() === handle.toLowerCase() ? current : null;
  }

  async getByTelegramId(telegramId: number): Promise<UserDoc | null> {
    assertActor(telegramId);
    return (
      (await this.actors.findOne({ _id: telegramId })) ??
      this.legacy.find({ telegramId }).sort({ updatedAt: -1 }).limit(1).next()
    );
  }

  async listAliasesByTelegramId(telegramId: number): Promise<string[]> {
    assertActor(telegramId);
    const [actor, old, members, messages] = await Promise.all([
      this.actors.findOne({ _id: telegramId }),
      this.legacy.distinct('handle', { telegramId }),
      this.db.collection('chat_members').distinct('handle', { telegramId }),
      this.db.collection('messages').distinct('userHandle', { telegramId, isBot: false }),
    ]);
    const result = new Set(actor?.aliases.map((a) => a.handle) ?? []);
    for (const alias of new Set([...old, ...members, ...messages])) {
      if (
        typeof alias === 'string' &&
        alias.startsWith('@') &&
        !result.has(alias) &&
        uniqueActor(await this.evidence(alias)) === telegramId
      )
        result.add(alias);
    }
    return [...result];
  }

  async scrubActor(telegramId: number): Promise<void> {
    assertActor(telegramId);
    await this.actors.updateOne(
      { _id: telegramId },
      { $set: { firstName: null, lastName: null, isPremium: false }, $inc: { revision: 1 } },
    );
    await this.legacy.updateMany(
      { telegramId },
      { $set: { firstName: null, lastName: null, isPremium: false } },
    );
    await this.db.collection('chat_members').deleteMany({ telegramId });
  }
}
