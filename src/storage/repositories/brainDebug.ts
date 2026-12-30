import { type Collection, type Db } from 'mongodb';
import type { BrainDebugTurn } from '../../brain/types.js';

/** Store and display a fixed list of counters and enums, including for legacy raw traces. */
export function summarizeTurn(turn: BrainDebugTurn) {
  return {
    version: 2 as const,
    chatId: turn.chatId,
    telegramTopicId: turn.telegramTopicId ?? null,
    inputMessageId: turn.inputMessageId,
    createdAt: turn.createdAt,
    scene: {
      energy: turn.scene?.energy,
      userIntent: turn.scene?.userIntent,
      risk: turn.scene?.risk,
    },
    evaluation: {
      action: turn.evaluation?.action,
      valueTarget: turn.evaluation?.valueTarget,
      confidence: turn.evaluation?.confidence,
    },
    cortex: turn.cortex
      ? {
          source: turn.cortex.source,
          intents: turn.cortex.intents,
          tools: turn.cortex.toolCalls.map((call) => call.tool),
          confidence: turn.cortex.confidence,
        }
      : null,
    plan: {
      action: turn.plan?.action,
      maxChars: turn.plan?.maxChars,
      memoryUseMode: turn.plan?.memoryUseMode,
    },
    sources: turn.providerSources?.length ?? 0,
    memories: turn.retrievedMemories?.length ?? 0,
    candidates: turn.candidates?.length ?? 0,
    blocked: turn.repetitionChecks?.filter((row) => !row.allowed).length ?? 0,
    outputChars: turn.finalText?.length ?? 0,
  };
}
type Trace = ReturnType<typeof summarizeTurn>;
type Stored = Trace | (BrainDebugTurn & { version?: never });

export class BrainDebugRepo {
  private readonly col: Collection<Stored>;
  constructor(
    db: Db,
    private readonly ttlDays: number,
  ) {
    this.col = db.collection<Stored>('brain_debug_turns');
  }
  async ensureIndexes() {
    await this.col.createIndex({ chatId: 1, telegramTopicId: 1, createdAt: -1 });
    if (this.ttlDays > 0)
      await this.col.createIndex(
        { createdAt: 1 },
        { name: 'braindebug_ttl', expireAfterSeconds: this.ttlDays * 86400 },
      );
  }
  async record(turn: BrainDebugTurn) {
    await this.col.insertOne(summarizeTurn(turn));
  }
  async getLast(chatId: number, telegramTopicId: number | null = null): Promise<Trace | null> {
    const item = await this.col.findOne(
      { chatId, telegramTopicId },
      { sort: { createdAt: -1 }, projection: { _id: 0 } },
    );
    if (!item) return null;
    return item.version === 2 ? item : summarizeTurn(item);
  }
}
