import type { Collection, Db } from 'mongodb';
import type { UsageDoc, UsageEventDoc } from '../../domain/entities.js';

export interface UsageDelta {
  points: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedTokens?: number;
  imageCalls?: number;
  transcriptionCalls?: number;
  visionCalls?: number;
  costEstimate?: number;
}

export interface UsageEventInput extends UsageDelta {
  modelAttempts?: import('../../providers/llm/requestContext.js').ModelAttempt[];
  audioSeconds?: number;
  handle: string;
  chatId: number;
  provider: string;
  model: string | null;
}

export class UsageRepo {
  private readonly col: Collection<UsageDoc>;
  private readonly events: Collection<UsageEventDoc>;

  constructor(
    db: Db,
    private readonly defaultLimit: number,
  ) {
    this.col = db.collection<UsageDoc>('usage');
    this.events = db.collection<UsageEventDoc>('usage_events');
  }

  static async ensureIndexes(db: Db): Promise<void> {
    const col = db.collection<UsageDoc>('usage');
    await col.createIndex({ handle: 1 }, { unique: true });
    const events = db.collection<UsageEventDoc>('usage_events');
    await events.createIndex({ handle: 1, createdAt: -1 });
    await events.createIndex({ chatId: 1, createdAt: -1 });
    await events.createIndex({ provider: 1, model: 1 });
    await events.createIndex({ createdAt: 1 });
  }

  /**
   * Ensure a usage doc exists and reset the rolling counter at the start of a new month.
   * (Fixes the original's buggy date comparison: we compare year+month explicitly.)
   */
  async ensureAndMaybeReset(
    handle: string,
    legacyAliases?: () => Promise<string[]>,
  ): Promise<void> {
    const now = new Date();
    const doc = await this.col.findOne({ handle });
    if (!doc) {
      const initial: UsageDoc = {
        handle,
        usage: 0,
        limit: this.defaultLimit,
        lastReset: now,
        inputTokens: 0,
        outputTokens: 0,
        estimatedTokens: 0,
        imageCalls: 0,
        transcriptionCalls: 0,
        visionCalls: 0,
        costEstimate: 0,
        updatedAt: now,
      };
      if (legacyAliases) {
        const aliases = await legacyAliases();
        const prior = await this.col.find({ handle: { $in: aliases } }).toArray();
        const limits = prior
          .map((row) => row.limit)
          .filter((value) => Number.isFinite(value) && value >= 0);
        if (limits.length) initial.limit = Math.min(...limits);
        for (const row of prior) {
          if (
            !(row.lastReset instanceof Date) ||
            row.lastReset.getUTCFullYear() !== now.getUTCFullYear() ||
            row.lastReset.getUTCMonth() !== now.getUTCMonth()
          )
            continue;
          for (const k of [
            'usage',
            'inputTokens',
            'outputTokens',
            'estimatedTokens',
            'imageCalls',
            'transcriptionCalls',
            'visionCalls',
            'costEstimate',
          ] as const) {
            initial[k] = (initial[k] ?? 0) + (row[k] ?? 0);
          }
        }
      }
      await this.col.updateOne({ handle }, { $setOnInsert: initial }, { upsert: true });
      return;
    }
    const last = doc.lastReset ?? now;
    const newPeriod =
      now.getUTCFullYear() !== last.getUTCFullYear() || now.getUTCMonth() !== last.getUTCMonth();
    if (newPeriod) {
      await this.col.updateOne(
        { handle, lastReset: last },
        {
          $set: {
            usage: 0,
            inputTokens: 0,
            outputTokens: 0,
            estimatedTokens: 0,
            imageCalls: 0,
            transcriptionCalls: 0,
            visionCalls: 0,
            costEstimate: 0,
            lastReset: now,
            updatedAt: now,
          },
        },
      );
    }
  }

  async getUsage(handle: string): Promise<number> {
    const doc = await this.col.findOne({ handle }, { projection: { usage: 1 } });
    return doc?.usage ?? 0;
  }

  async getLimit(handle: string): Promise<number> {
    const doc = await this.col.findOne({ handle }, { projection: { limit: 1 } });
    return doc?.limit ?? this.defaultLimit;
  }

  async getReport(handle: string): Promise<{ usage: number; limit: number; lastReset: Date }> {
    const doc = await this.col.findOne({ handle });
    return {
      usage: doc?.usage ?? 0,
      limit: doc?.limit ?? this.defaultLimit,
      lastReset: doc?.lastReset ?? new Date(),
    };
  }

  /** Record a usage delta against the rolling counters and append a detailed event. */
  async chatTotals(chatId: number) {
    const result = await this.events
      .aggregate<{
        attempts: number;
        failures: number;
        audioSeconds: number;
        imageCalls: number;
      }>([
        { $match: { chatId, createdAt: { $gte: new Date(Date.now() - 86400_000) } } },
        {
          $group: {
            _id: null,
            attempts: { $sum: { $size: { $ifNull: ['$modelAttempts', []] } } },
            failures: {
              $sum: {
                $size: {
                  $filter: {
                    input: { $ifNull: ['$modelAttempts', []] },
                    as: 'a',
                    cond: { $ne: ['$$a.status', 'ok'] },
                  },
                },
              },
            },
            audioSeconds: { $sum: '$audioSeconds' },
            imageCalls: { $sum: '$imageCalls' },
          },
        },
      ])
      .next();
    return {
      attempts: result?.attempts ?? 0,
      failures: result?.failures ?? 0,
      audioSeconds: Math.round(result?.audioSeconds ?? 0),
      imageCalls: result?.imageCalls ?? 0,
    };
  }

  async record(event: UsageEventInput): Promise<void> {
    const now = new Date();
    await this.col.updateOne(
      { handle: event.handle },
      {
        $inc: {
          usage: event.points,
          inputTokens: event.inputTokens ?? 0,
          outputTokens: event.outputTokens ?? 0,
          estimatedTokens: event.estimatedTokens ?? 0,
          imageCalls: event.imageCalls ?? 0,
          transcriptionCalls: event.transcriptionCalls ?? 0,
          visionCalls: event.visionCalls ?? 0,
          costEstimate: event.costEstimate ?? 0,
        },
        $set: { updatedAt: now },
        $setOnInsert: { handle: event.handle, limit: this.defaultLimit, lastReset: now },
      },
      { upsert: true },
    );
    await this.events.insertOne({
      handle: event.handle,
      chatId: event.chatId,
      provider: event.provider,
      model: event.model,
      inputTokens: event.inputTokens ?? 0,
      outputTokens: event.outputTokens ?? 0,
      estimatedTokens: event.estimatedTokens ?? 0,
      imageCalls: event.imageCalls ?? 0,
      transcriptionCalls: event.transcriptionCalls ?? 0,
      audioSeconds: event.audioSeconds ?? 0,
      ...(event.modelAttempts?.length ? { modelAttempts: event.modelAttempts } : {}),
      visionCalls: event.visionCalls ?? 0,
      points: event.points,
      costEstimate: event.costEstimate ?? 0,
      createdAt: now,
    });
  }
}
