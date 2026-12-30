import type { EmbeddingsConfig } from '../config/index.js';
import type { LLMProvider } from '../providers/llm/types.js';
import { childLogger } from '../utils/logger.js';

import type { EmbeddingBatch } from './types.js';

const log = childLogger('embedder');

export interface Embedder {
  readonly enabled: boolean;
  embed(texts: string[]): Promise<number[][]>;
  embedBatch?(texts: string[]): Promise<EmbeddingBatch>;
}

const EMBEDDER_FAILURE_COOLDOWN_MS = 60_000;

export class LLMEmbedder implements Embedder {
  private retryAt = 0;

  constructor(
    private readonly llm: LLMProvider,
    private readonly cfg: Pick<EmbeddingsConfig, 'enabled' | 'dim'>,
  ) {}

  get enabled(): boolean {
    return this.cfg.enabled && Date.now() >= this.retryAt && this.llm.capabilities.embeddings;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return (await this.embedBatch(texts)).vectors;
  }

  async embedBatch(texts: string[]): Promise<EmbeddingBatch> {
    if (!this.enabled || texts.length === 0) return { vectors: [] };
    try {
      const batch: EmbeddingBatch = this.llm.embedBatch
        ? await this.llm.embedBatch(texts)
        : { vectors: (await this.llm.embed?.(texts)) ?? [] };
      if (
        batch.vectors.length !== texts.length ||
        batch.vectors.some((v) => v.length !== this.cfg.dim || !v.every(Number.isFinite)) ||
        (batch.space && batch.space.dim !== this.cfg.dim)
      )
        return { vectors: [] };
      return batch;
    } catch (err) {
      this.retryAt = Date.now() + EMBEDDER_FAILURE_COOLDOWN_MS;
      log.warn(
        { err, cooldownMs: EMBEDDER_FAILURE_COOLDOWN_MS },
        'embedding endpoint unavailable; cooling down before retry (falling back to keyword retrieval)',
      );
      return { vectors: [] };
    }
  }
}

export class NullEmbedder implements Embedder {
  readonly enabled = false;

  async embed(): Promise<number[][]> {
    return [];
  }
}

export class QueryVectorCache {
  private readonly cache = new Map<string, Promise<number[]>>();

  constructor(private readonly embedder: Embedder) {}

  async vector(text: string): Promise<number[]> {
    const key = text.trim();
    if (!key || !this.embedder.enabled) return [];
    const existing = this.cache.get(key);
    if (existing) return existing;
    const promise = this.embedder.embed([key]).then((vectors) => vectors[0] ?? []);
    this.cache.set(key, promise);
    return promise;
  }
}

export function createEmbedder(llm: LLMProvider, cfg: EmbeddingsConfig): Embedder {
  if (!cfg.enabled || !llm.capabilities.embeddings) return new NullEmbedder();
  return new LLMEmbedder(llm, cfg);
}
