import { randomUUID } from 'node:crypto';
import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { TermsRepo } from './terms.js';

const DAY = 86_400_000;
const LIFETIME = 90;
const MAX_REFERENCES = 50;
export const referenceKinds = ['message', 'file', 'source', 'reminder', 'result'] as const;
export type ReferenceKind = (typeof referenceKinds)[number];
export interface ProjectScope {
  ownerTelegramId: number;
  chatId: number;
  threadId: number | null;
}
interface Reference {
  messageId: number;
  kind: ReferenceKind;
  expiresAt: Date;
}
interface TopicProject extends ProjectScope {
  _id: string;
  consentRevision: number;
  version: string;
  title: string;
  expiresAt: Date;
  references: Reference[];
}

export type ProjectOperation =
  | { action: 'create' | 'rename'; title: string }
  | { action: 'add'; kind: ReferenceKind; messageId: number; days?: number }
  | { action: 'remove'; messageId: number }
  | { action: 'delete' }
  | { action: 'list'; query?: string };

export type ProjectResult =
  | { status: 'ok'; title: string; expiresAt: Date; references: Reference[] }
  | {
      status:
        | 'denied'
        | 'changed'
        | 'empty'
        | 'exists'
        | 'invalid'
        | 'missing'
        | 'full'
        | 'deleted';
    };

/** The project stores user-chosen labels and pointers only. No Telegram content or media bytes. */
export class ProjectsRepo {
  private readonly col: Collection<TopicProject>;
  constructor(
    db: Db,
    private readonly terms: Pick<TermsRepo, 'revision' | 'withoutHistory'>,
  ) {
    this.col = db.collection<TopicProject>('topic_projects');
  }
  async ensureIndexes(): Promise<void> {
    await this.col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.col.createIndex({ ownerTelegramId: 1, consentRevision: 1 });
  }
  async eraseActor(ownerTelegramId: number): Promise<void> {
    await this.col.deleteMany({ ownerTelegramId });
  }

  async execute(
    scope: ProjectScope,
    op: ProjectOperation,
    now = new Date(),
  ): Promise<ProjectResult> {
    const { ownerTelegramId, chatId, threadId } = scope;
    if (
      !Number.isSafeInteger(ownerTelegramId) ||
      ownerTelegramId <= 0 ||
      !Number.isSafeInteger(chatId) ||
      !chatId ||
      (threadId !== null && (!Number.isSafeInteger(threadId) || threadId < 0))
    )
      return { status: 'denied' };
    if (
      'title' in op &&
      (!op.title.trim() || op.title.length > 100 || /[\p{Cc}\p{Cf}]/u.test(op.title))
    )
      return { status: 'invalid' };
    if ('messageId' in op && (!Number.isSafeInteger(op.messageId) || op.messageId <= 0))
      return { status: 'invalid' };
    const consentRevision = await this.terms.revision(ownerTelegramId);
    if (
      consentRevision === null ||
      (await this.terms.withoutHistory(ownerTelegramId, chatId, threadId))
    )
      return { status: 'denied' };
    const _id = JSON.stringify([ownerTelegramId, chatId, threadId, consentRevision]);
    const key = { _id, ownerTelegramId, chatId, threadId, consentRevision };
    // TTL deletion can lag. Expired records are never read or resurrected.
    const project = await this.col.findOne({ ...key, expiresAt: { $gt: now } });
    if (op.action === 'create' && project) return { status: 'exists' };
    if (op.action !== 'create' && !project) return { status: 'empty' };
    const expiry = (days: number) => new Date(now.getTime() + days * DAY);
    const current: TopicProject = project
      ? { ...project }
      : {
          ...key,
          title: '',
          version: randomUUID(),
          expiresAt: expiry(LIFETIME),
          references: [],
        };
    const previous = { ...key, version: current.version };
    let refs = current.references.filter((r) => r.expiresAt > now);
    if (op.action === 'delete') {
      return (await this.col.deleteOne(previous)).deletedCount
        ? { status: 'deleted' }
        : { status: 'changed' };
    }
    if ('title' in op) current.title = op.title.trim();
    if (op.action === 'add') {
      const days = op.days ?? (op.kind === 'file' ? 7 : LIFETIME);
      if (!Number.isSafeInteger(days) || days < 1 || days > LIFETIME) return { status: 'invalid' };
      refs = refs.filter((r) => r.messageId !== op.messageId);
      if (refs.length >= MAX_REFERENCES) return { status: 'full' };
      refs.unshift({ messageId: op.messageId, kind: op.kind, expiresAt: expiry(days) });
    }
    if (op.action === 'remove') {
      if (!refs.some((r) => r.messageId === op.messageId)) return { status: 'missing' };
      refs = refs.filter((r) => r.messageId !== op.messageId);
    }
    const write = op.action !== 'list';
    if (write || refs.length !== current.references.length) {
      current.references = refs;
      current.version = randomUUID();
      if (write) current.expiresAt = expiry(LIFETIME);
      try {
        const outcome =
          op.action === 'create'
            ? await this.col.replaceOne({ ...key, expiresAt: { $lte: now } }, current, {
                upsert: true,
              })
            : await this.col.replaceOne(previous, current);
        if (!outcome.matchedCount && !outcome.upsertedCount) return { status: 'changed' };
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 11000) return { status: 'changed' };
        throw error;
      }
    }
    // A concurrent erasure may have completed before a delayed insert. Purge only this
    // obsolete consent revision, never the owner's newer project.
    const privateSession = await this.terms.withoutHistory(ownerTelegramId, chatId, threadId);
    if ((await this.terms.revision(ownerTelegramId)) !== consentRevision) {
      await this.col.deleteOne(key);
      return { status: 'denied' };
    }
    if (privateSession) {
      // If the actor opted out while this write was in flight, undo our own version
      // only. Never resurrect an erased record or overwrite a later edit.
      if (write) {
        const ours = { ...key, version: current.version };
        if (project) await this.col.replaceOne(ours, { ...project, version: randomUUID() });
        else await this.col.deleteOne(ours);
      }
      return { status: 'denied' };
    }
    if (op.action === 'list' && op.query) {
      const query = op.query.replace(/^#/u, '').toLowerCase();
      if (referenceKinds.some((kind) => kind === query))
        refs = refs.filter((r) => r.kind === query);
      else if (/^\d+$/u.test(query)) refs = refs.filter((r) => String(r.messageId) === query);
      else if (!current.title.toLowerCase().includes(query)) refs = [];
    }
    return { status: 'ok', title: current.title, expiresAt: current.expiresAt, references: refs };
  }
}
