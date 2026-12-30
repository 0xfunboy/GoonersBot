import type { Storage } from '../storage/index.js';
import type { StoredMessage } from '../storage/repositories/messages.js';
import type { MemoryMiner } from './memoryMiner.js';
import { isSensitiveMemory, isUnsafeSocialMemory } from './memoryMiner.js';
import { findDuplicate } from './memoryDeduper.js';
import type { MemoryCandidate, MemoryItem, MemoryCategory, MemorySubjectType } from './types.js';
import { childLogger } from '../utils/logger.js';

const log = childLogger('lore-engine');

function sameSubject(
  left: Pick<MemoryItem, 'subjectType' | 'subjectHandle' | 'telegramTopicId'>,
  right: Pick<MemoryCandidate, 'subjectType' | 'subjectHandle' | 'telegramTopicId'>,
): boolean {
  return (
    left.subjectType === right.subjectType &&
    (left.telegramTopicId ?? null) === (right.telegramTopicId ?? null) &&
    (left.subjectHandle ?? '').trim().toLowerCase() ===
      (right.subjectHandle ?? '').trim().toLowerCase()
  );
}

export interface MineAndStoreResult {
  stored: number;
  reinforced: number;
  updated: number;
  expired: number;
  candidates: number;
}

/**
 * LoreEngine: the single entry point for reading/writing durable memory. It mines, dedupes,
 * persists, reinforces, retrieves and expires `memory_items`. Reply generation never dumps raw
 * memory - it goes through the retriever.
 */
export class LoreEngine {
  constructor(
    private readonly storage: Storage,
    private readonly miner: MemoryMiner,
  ) {}

  /** Mine a window and persist accepted candidates (dedup-aware). */
  async mineAndStore(params: {
    chatId: number;
    messages: StoredMessage[];
    language: string;
    nsfwEnabled: boolean;
    minConfidence: number;
    source: MemoryItem['source'];
    createdByHandle: string | null;
    eligibleSourceMessageIds?: readonly number[];
    beforeCommit?: () => Promise<void>;
  }): Promise<MineAndStoreResult> {
    const [available, knownHandles] = await Promise.all([
      // Keep the complete retained set available for local relevance selection and dedupe. The
      // prompt builder sends only a compact top slice, so this no longer inflates Gemma input.
      this.storage.memoryItems.listActive(params.chatId, 1_000),
      this.storage.chatMembers.listHandles(params.chatId),
    ]);
    const topicsInScope = new Set(params.messages.map((m) => m.telegramTopicId ?? null));
    const existing = available.filter((item) => topicsInScope.has(item.telegramTopicId ?? null));
    const candidates = await this.miner.extractCandidates({
      messages: params.messages,
      existingMemories: existing,
      language: params.language,
      nsfwEnabled: params.nsfwEnabled,
      minConfidence: params.minConfidence,
      eligibleSourceMessageIds: params.eligibleSourceMessageIds,
      knownHandles,
    });

    await params.beforeCommit?.();
    let stored = 0;
    let reinforced = 0;
    let updated = 0;
    let expired = 0;
    for (const c of candidates) {
      const evidence = params.messages.filter(
        (message) =>
          !message.isBot &&
          message.messageId != null &&
          c.sourceMessageIds.includes(message.messageId),
      );
      const topics = new Set(evidence.map((message) => message.telegramTopicId ?? null));
      // An aggregate about two forum topics has no safe single-topic provenance.
      if (topics.size > 1) continue;
      c.telegramTopicId = evidence[0]?.telegramTopicId ?? null;
      c.subjectTelegramId =
        evidence.find((message) => message.handle.toLowerCase() === c.subjectHandle?.toLowerCase())
          ?.telegramId ?? null;
      const target =
        c.targetMemoryId != null
          ? existing.find((item) => item._id === c.targetMemoryId)
          : undefined;
      if (c.operation === 'expire') {
        if (
          target?._id &&
          target.chatId === params.chatId &&
          c.confidence >= 0.82 &&
          c.sourceMessageIds.length > 0 &&
          sameSubject(target, c)
        ) {
          if (await this.storage.memoryItems.expireById(params.chatId, target._id)) {
            target.status = 'expired';
            expired += 1;
          }
        }
        continue;
      }
      if (c.operation === 'update') {
        const compatibleCategory =
          target?.category === c.category ||
          (target?.category === 'recurring_topic' && c.category === 'preference') ||
          (target?.category === 'preference' && c.category === 'recurring_topic');
        if (
          target?._id &&
          target.chatId === params.chatId &&
          sameSubject(target, c) &&
          compatibleCategory &&
          c.confidence >= 0.72 &&
          c.sourceMessageIds.length > 0 &&
          (await this.storage.memoryItems.updateFromCandidate(target._id, c))
        ) {
          Object.assign(target, c, {
            status: 'active',
            revision: (target.revision ?? 1) + 1,
            updatedAt: new Date(),
          });
          updated += 1;
        }
        // `update` is never a fallback insertion. Invalid/missing targets require fresh evidence
        // from a later pass rather than silently creating a contradictory second item.
        continue;
      }
      if (c.operation === 'reinforce') {
        if (
          target?._id &&
          target.chatId === params.chatId &&
          sameSubject(target, c) &&
          (await this.storage.memoryItems.reinforce(target._id, c.sourceMessageIds))
        ) {
          reinforced += 1;
        }
        // `reinforce` without its exact target is not a new memory.
        continue;
      }
      const dup = findDuplicate(c, existing);
      if (dup && dup._id) {
        if (await this.storage.memoryItems.reinforce(dup._id, c.sourceMessageIds)) {
          reinforced += 1;
        }
        continue;
      }
      try {
        const item = await this.storage.memoryItems.insertCandidate(
          params.chatId,
          c,
          params.source,
          params.createdByHandle,
        );
        existing.push(item);
        stored += 1;
      } catch (err) {
        // unique-index race on normalizedText => treat as reinforce-noop
        log.debug({ err }, 'insert candidate skipped (duplicate)');
      }
    }
    log.info(
      {
        chatId: params.chatId,
        candidates: candidates.length,
        stored,
        reinforced,
        updated,
        expired,
      },
      'mineAndStore',
    );
    return { stored, reinforced, updated, expired, candidates: candidates.length };
  }

  /** Admin manual insert (/setfact). Returns false if rejected (sensitive/empty). */
  async addManual(params: {
    chatId: number;
    subjectHandle: string | null;
    text: string;
    createdByHandle: string;
    toxicity?: MemoryItem['toxicity'];
    category?: MemoryCategory;
    telegramTopicId?: number | null;
    subjectTelegramId?: number | null;
    sourceMessageId?: number;
    source?: Extract<MemoryItem['source'], 'self_declared' | 'admin'>;
  }): Promise<boolean> {
    const text = params.text.trim();
    if (text.length === 0 || isSensitiveMemory(text) || isUnsafeSocialMemory(text)) return false;
    const subjectType: MemorySubjectType = params.subjectHandle ? 'user' : 'group';
    const category: MemoryCategory =
      params.category ?? (params.subjectHandle ? 'reputation' : 'group_lore');
    const candidate: MemoryCandidate = {
      subjectType,
      telegramTopicId: params.telegramTopicId ?? null,
      subjectTelegramId: params.subjectTelegramId ?? null,
      subjectHandle: params.subjectHandle,
      involvedHandles: params.subjectHandle ? [params.subjectHandle] : [],
      category,
      text,
      normalizedText: text.toLowerCase().replace(/\s+/g, ' ').trim(),
      confidence: 0.9,
      salience: 0.7,
      toxicity: params.toxicity ?? 'clean',
      sourceMessageIds: params.sourceMessageId ? [params.sourceMessageId] : [],
      reason: 'manual insert',
    };
    const existing = await this.storage.memoryItems.listActive(params.chatId, 300);
    const dup = findDuplicate(candidate, existing);
    if (dup && dup._id) {
      await this.storage.memoryItems.reinforce(dup._id, []);
      return true;
    }
    await this.storage.memoryItems.insertCandidate(
      params.chatId,
      candidate,
      params.source ?? 'admin',
      params.createdByHandle,
    );
    return true;
  }

  listForSubject(chatId: number, subjectHandle: string): Promise<MemoryItem[]> {
    return this.storage.memoryItems.listForSubject(chatId, subjectHandle, ['active']);
  }

  topLore(chatId: number, limit = 5, telegramTopicId: number | null = null): Promise<MemoryItem[]> {
    return this.storage.memoryItems.listTopLore(chatId, limit, telegramTopicId);
  }

  listActive(chatId: number, limit = 200): Promise<MemoryItem[]> {
    return this.storage.memoryItems.listActive(chatId, limit);
  }

  expireForSubject(chatId: number, subjectHandle: string): Promise<number> {
    return this.storage.memoryItems.expireBySubject(chatId, subjectHandle);
  }

  expireById(chatId: number, id: string): Promise<boolean> {
    return this.storage.memoryItems.expireById(chatId, id);
  }

  expireBySourceMessage(chatId: number, messageId: number): Promise<number> {
    return this.storage.memoryItems.expireBySourceMessage(chatId, messageId);
  }

  markUsed(ids: string[]): Promise<void> {
    return this.storage.memoryItems.markUsed(ids);
  }

  adjustSalience(id: string, delta: number, positive: boolean): Promise<void> {
    return this.storage.memoryItems.adjustSalience(id, delta, positive);
  }

  /** Boot-safe hygiene for legacy lore written before provenance and social-safety rules existed. */
  async maintainLegacyMemory(chatId: number): Promise<{ unsafeExpired: number; cooled: number }> {
    const active = await this.storage.memoryItems.listActive(chatId, 1_000);
    let unsafeExpired = 0;
    for (const item of active) {
      if (item._id && isUnsafeSocialMemory(item.text)) {
        if (await this.storage.memoryItems.expireById(chatId, item._id)) unsafeExpired += 1;
      }
    }
    const cooled = await this.storage.memoryItems.coolOverused(chatId);
    return { unsafeExpired, cooled };
  }
}
