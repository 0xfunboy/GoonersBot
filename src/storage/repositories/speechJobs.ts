import type { Collection, Db, Filter } from 'mongodb';
import type { SpeechCheckpoint } from '../../providers/voice/stt.js';
import type { SpeechLanguage, TranscriptFormat } from '../../providers/voice/transcript.js';

type State = 'queued' | 'running' | 'sending' | 'done' | 'failed' | 'cancelled' | 'outcome_unknown';

export interface SpeechScope {
  botId: number;
  chatId: number;
  threadId: number | null;
  actorId: number;
}

export interface SpeechSubmission extends SpeechScope {
  _id: string;
  requestId: number;
  source: 'current' | 'reply';
  sourceId: number;
  fileId: string;
  fileSize?: number;
  format?: TranscriptFormat;
  language?: SpeechLanguage;
  at?: number;
  model: string;
  consent: { id: number; revision: number }[];
}

export interface SpeechJob extends SpeechSubmission {
  state: State;
  createdAt: Date;
  expiresAt: Date;
  leaseUntil?: Date;
  owner?: string;
  progressId?: number;
  checkpoint?: SpeechCheckpoint;
  receipt?: number;
}

const LEASE_MS = 90_000;
const RETENTION_MS = 60 * 60_000;
const releasePayload = {
  fileId: '',
  fileSize: '',
  checkpoint: '',
  owner: '',
  leaseUntil: '',
} as const;

/** Volatile job payload, durable claim. A claimed delivery is never resent after a lost response. */
export class SpeechJobsRepo {
  private readonly jobs: Collection<SpeechJob>;
  constructor(db: Db) {
    this.jobs = db.collection<SpeechJob>('speech_jobs');
  }

  async ensureIndexes(): Promise<void> {
    await this.jobs.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.jobs.createIndex({ botId: 1, state: 1, createdAt: 1 });
    await this.jobs.createIndex({ 'consent.id': 1 });
  }

  async enqueue(job: SpeechSubmission): Promise<boolean> {
    const now = new Date();
    const inserted = await this.jobs.updateOne(
      { _id: job._id },
      {
        $setOnInsert: {
          ...job,
          state: 'queued',
          createdAt: now,
          expiresAt: new Date(now.getTime() + RETENTION_MS),
        },
      },
      { upsert: true },
    );
    return inserted.upsertedCount === 1;
  }

  async attach(id: string, progressId: number): Promise<void> {
    await this.jobs.updateOne(
      { _id: id, state: 'queued', progressId: { $exists: false } },
      { $set: { progressId } },
    );
  }

  /** Wait briefly for the progress receipt. A crash before attach must not strand the job. */
  claim(botId: number, owner: string): Promise<SpeechJob | null> {
    const now = new Date();
    return this.jobs.findOneAndUpdate(
      {
        botId,
        expiresAt: { $gt: now },
        $or: [
          { state: 'queued', progressId: { $exists: true } },
          { state: 'queued', createdAt: { $lt: new Date(now.getTime() - 60_000) } },
          { state: 'running', leaseUntil: { $lte: now } },
        ],
      },
      { $set: { state: 'running', owner, leaseUntil: new Date(now.getTime() + LEASE_MS) } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
  }

  private held(id: string, owner: string): Filter<SpeechJob> {
    const now = new Date();
    return { _id: id, owner, state: 'running', leaseUntil: { $gt: now }, expiresAt: { $gt: now } };
  }

  async renew(id: string, owner: string, checkpoint?: SpeechCheckpoint): Promise<boolean> {
    const update = await this.jobs.updateOne(this.held(id, owner), {
      $set: {
        leaseUntil: new Date(Date.now() + LEASE_MS),
        ...(checkpoint ? { checkpoint } : {}),
      },
    });
    return update.matchedCount === 1;
  }

  async release(id: string, owner: string): Promise<void> {
    await this.jobs.updateOne(this.held(id, owner), {
      $set: { state: 'queued' },
      $unset: { owner: '', leaseUntil: '' },
    });
  }

  async cancel(id: string, scope: SpeechScope, progressId: number): Promise<boolean> {
    const update = await this.jobs.updateOne(
      { _id: id, ...scope, progressId, state: { $in: ['queued', 'running'] } },
      { $set: { state: 'cancelled' }, $unset: releasePayload },
    );
    return update.modifiedCount === 1;
  }

  async leaveRunning(
    id: string,
    owner: string,
    state: 'sending' | 'cancelled' | 'failed',
  ): Promise<boolean> {
    const update = await this.jobs.updateOne(this.held(id, owner), {
      $set: { state },
      $unset: releasePayload,
    });
    return update.modifiedCount === 1;
  }

  async delivered(
    id: string,
    state: 'done' | 'failed' | 'outcome_unknown' | 'cancelled',
    receipt?: number,
  ): Promise<void> {
    await this.jobs.updateOne(
      { _id: id, state: 'sending' },
      { $set: { state, ...(receipt ? { receipt } : {}) } },
    );
  }

  async eraseActor(actorId: number): Promise<void> {
    await this.jobs.deleteMany({ 'consent.id': actorId });
  }
}
