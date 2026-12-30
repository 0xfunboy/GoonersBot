import { AsyncLocalStorage } from 'node:async_hooks';

import type { QuotaPlanId } from '../../quota/plans.js';
import type { TokenUsage } from './types.js';

interface LlmRequestContext {
  groupPlan: QuotaPlanId;
  chatId: number | undefined;
  maxAttempts: number;
  deadline: number;
  attempts: ModelAttempt[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    estimated: boolean;
    calls: number;
  };
}

const storage = new AsyncLocalStorage<LlmRequestContext>();

/** Scope every LLM call made for one Telegram update to its group's quota plan. */
export function runWithGroupPlan<T>(
  groupPlan: QuotaPlanId,
  task: () => Promise<T>,
  limits: TurnLimits = {},
): Promise<T> {
  return storage.run(
    {
      groupPlan,
      chatId: limits.chatId,
      maxAttempts: limits.maxAttempts ?? 24,
      deadline: Date.now() + (limits.timeoutMs ?? 240_000),
      attempts: [],
      usage: { inputTokens: 0, outputTokens: 0, estimated: false, calls: 0 },
    },
    task,
  );
}

export function currentGroupPlan(): QuotaPlanId | undefined {
  return storage.getStore()?.groupPlan;
}

/** Provider-level accounting catches every internal call, including JSON repair and agent planning. */
export function recordCurrentLlmUsage(usage: TokenUsage): void {
  const current = storage.getStore()?.usage;
  if (!current) return;
  current.inputTokens += Math.max(0, usage.inputTokens ?? 0);
  current.outputTokens += Math.max(0, usage.outputTokens ?? 0);
  current.estimated ||= usage.estimated;
  current.calls += 1;
}

export function currentLlmUsage():
  | { inputTokens: number; outputTokens: number; estimated: boolean; calls: number }
  | undefined {
  const usage = storage.getStore()?.usage;
  return usage ? { ...usage } : undefined;
}

export type LlmStage =
  | 'chat'
  | 'stream'
  | 'structured'
  | 'repair'
  | 'cortex'
  | 'scene'
  | 'evaluation'
  | 'vision'
  | 'image'
  | 'transcription'
  | 'embedding';
export interface ModelAttempt {
  stage: LlmStage;
  provider: string;
  requested: string;
  observed?: string;
  elapsedMs: number;
  tokens: number;
  status: 'ok' | 'failed' | 'cancelled' | 'timeout' | 'quota' | 'invalid_format';
}
export interface TurnLimits {
  chatId?: number;
  maxAttempts?: number;
  timeoutMs?: number;
}
const recent = new Map<number, ModelAttempt[]>();
function safeLabel(label: string) {
  return /^[\w./:@-]{1,120}$/.test(label) &&
    !label.includes('://') &&
    !label.startsWith('/') &&
    !label.includes('..') &&
    !label.includes('@') &&
    !/^sk-/i.test(label)
    ? label
    : 'unknown';
}

export class ModelBudgetExceeded extends Error {
  constructor() {
    super('Turn model budget exhausted');
    this.name = 'ModelBudgetExceeded';
  }
}

export function startModelAttempt(
  stage: LlmStage,
  provider: string,
  model: string,
  timeout: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const turn = storage.getStore();
  const started = Date.now();
  const left = turn ? turn.deadline - started : timeout;
  if (turn && (turn.attempts.length >= turn.maxAttempts || left < 250))
    throw new ModelBudgetExceeded();
  const entry: ModelAttempt = {
    stage,
    provider: safeLabel(provider),
    requested: safeLabel(model),
    elapsedMs: 0,
    tokens: 0,
    status: 'failed',
  };
  turn?.attempts.push(entry);
  return {
    timeoutMs: Math.min(timeout, left),
    finish(status: ModelAttempt['status'], observed?: string, usage?: TokenUsage) {
      entry.elapsedMs = Math.max(0, Date.now() - started);
      entry.status = status;
      if (observed) entry.observed = safeLabel(observed);
      entry.tokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
      if (turn?.chatId !== undefined) {
        const batch = recent.get(turn.chatId) ?? [];
        recent.delete(turn.chatId);
        recent.set(turn.chatId, [...batch.slice(-63), entry]);
        if (recent.size > 256) recent.delete(recent.keys().next().value!);
      }
    },
  };
}

export function currentModelAttempts(): ModelAttempt[] {
  return (storage.getStore()?.attempts ?? []).map((entry) => ({ ...entry }));
}
export function recentModelAttempts(chatId: number) {
  return (recent.get(chatId) ?? []).map((entry) => ({ ...entry }));
}

export function noteInvalidFormat(model: string) {
  const row = storage
    .getStore()
    ?.attempts.findLast((entry) => entry.observed === model && entry.status === 'ok');
  if (row) row.status = 'invalid_format';
}
