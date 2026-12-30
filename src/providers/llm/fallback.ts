import type { EmbeddingBatch } from '../../rag/types.js';
import { currentGroupPlan, ModelBudgetExceeded } from './requestContext.js';
import { childLogger } from '../../utils/logger.js';
import type {
  AutoEngageScore,
  ChatRequest,
  ChatResult,
  ImageRequest,
  ImageResult,
  JsonRequest,
  LLMProvider,
  ProviderCapabilities,
  ScoreAutoEngageRequest,
  TranscribeRequest,
  VisionRequest,
} from './types.js';

const log = childLogger('llm-fallback');

/**
 * Wraps a primary LLM provider with a fallback one: if a primary chat/reasoning call throws
 * (timeout, connection refused, 5xx…), the same call is retried on the fallback provider. This is
 * transparent to every caller (it implements LLMProvider).
 *
 * Capability methods (vision/transcription/image) and capabilities are taken from the PRIMARY -
 * those backends are configured independently and the fallback is meant for chat resilience.
 * Streaming falls back only if the primary fails before emitting any chunk (a mid-stream failure
 * can't be cleanly restarted without duplicating text).
 */
export class FallbackLLMProvider implements LLMProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;

  visionCompletion?: (req: VisionRequest) => Promise<ChatResult>;
  transcribeAudio?: (req: TranscribeRequest) => Promise<string>;
  generateImage?: (req: ImageRequest) => Promise<ImageResult>;
  embedBatch?: (texts: string[]) => Promise<EmbeddingBatch>;
  embed?: (texts: string[]) => Promise<number[][]>;
  private readonly circuitByOperation = new Map<
    string,
    { openUntil: number; consecutiveFailures: number }
  >();

  constructor(
    private readonly primary: LLMProvider,
    private readonly fallback: LLMProvider,
    private readonly policy: { allowFree?: boolean } = {},
  ) {
    this.name = `${primary.name}->${fallback.name}`;
    this.capabilities = {
      ...primary.capabilities,
      embeddings: primary.capabilities.embeddings || fallback.capabilities.embeddings,
    };
    if (primary.visionCompletion) this.visionCompletion = (r) => primary.visionCompletion!(r);
    if (primary.transcribeAudio) this.transcribeAudio = (r) => primary.transcribeAudio!(r);
    if (primary.generateImage) this.generateImage = (r) => primary.generateImage!(r);
    if (this.capabilities.embeddings) {
      this.embedBatch = (texts) => this.doEmbed(texts);
      this.embed = async (texts) => (await this.doEmbed(texts)).vectors;
    }
  }

  private async withFallback<T>(
    label: string,
    primaryCall: () => Promise<T>,
    fallbackCall: () => Promise<T>,
    signal?: AbortSignal,
    model?: string,
  ): Promise<T> {
    if (signal?.aborted) throw abortReason(signal);
    const runFallback = async (): Promise<T> => {
      if (signal?.aborted) throw abortReason(signal);
      const result = await fallbackCall();
      if (signal?.aborted) throw abortReason(signal);
      return result;
    };
    const key = circuitKey(label, model);
    if (this.open(key)) {
      if (!this.canFallBack()) throw new Error('Primary model cooling down; no eligible fallback');
      return runFallback();
    }
    try {
      const result = await primaryCall();
      if (signal?.aborted) throw abortReason(signal);
      this.close(key);
      return result;
    } catch (err) {
      if (signal?.aborted) throw abortReason(signal);
      if (err instanceof ModelBudgetExceeded || (err instanceof Error && err.name === 'AbortError'))
        throw err;
      this.notePrimaryFailure(label, model, err);
      if (!this.canFallBack()) throw err;
      return runFallback();
    }
  }

  private canFallBack(): boolean {
    return currentGroupPlan() !== 'free' || this.policy.allowFree === true;
  }

  private open(key: string): boolean {
    const now = Date.now();
    return [key, 'service'].some((k) => (this.circuitByOperation.get(k)?.openUntil ?? 0) > now);
  }

  private close(key: string): void {
    // An in-flight success must not erase a newer service-wide outage.
    for (const k of [key, 'service']) {
      if ((this.circuitByOperation.get(k)?.openUntil ?? 0) <= Date.now())
        this.circuitByOperation.delete(k);
    }
  }

  private notePrimaryFailure(operation: string, model: string | undefined, error: unknown): void {
    const kind = classifyLlmFailure(error);
    // A nested wrapper reports the last endpoint's failure, not a simultaneous outage of all
    // endpoints behind it. Leave provider-wide throttling to the wrapper nearest the endpoint.
    const key =
      kind === 'service_unavailable' && !(this.primary instanceof FallbackLLMProvider)
        ? 'service'
        : circuitKey(operation, model);
    const current = this.circuitByOperation.get(key) ?? {
      openUntil: 0,
      consecutiveFailures: 0,
    };
    const consecutiveFailures = current.consecutiveFailures + 1;
    // Do not hammer an exhausted free quota on every internal brain stage. The short exponential
    // circuit closes automatically, so a recovered primary returns without a process restart.
    const cooldownMs = Math.min(5 * 60_000, 15_000 * 2 ** Math.min(4, consecutiveFailures - 1));
    log.warn(
      { provider: this.primary.name, operation, model: model ?? 'default', kind, cooldownMs },
      'LLM circuit opened',
    );
    if (!this.circuitByOperation.has(key) && this.circuitByOperation.size >= 256) {
      // Model overrides must not create an unbounded per-request map.
      for (const [k, v] of this.circuitByOperation)
        if (k !== 'service' && v.openUntil <= Date.now()) this.circuitByOperation.delete(k);
      const oldest = [...this.circuitByOperation.keys()].find((k) => k !== 'service');
      if (oldest && this.circuitByOperation.size >= 256) this.circuitByOperation.delete(oldest);
    }
    this.circuitByOperation.set(key, {
      consecutiveFailures,
      openUntil: Date.now() + cooldownMs,
    });
  }

  /**
   * Per-call model overrides belong to the primary route. A fallback endpoint has its own
   * configured model and may not expose the primary model name at all.
   */
  private fallbackRequest<T extends { model?: string }>(req: T): Omit<T, 'model'> {
    const { model: _primaryModel, ...fallbackReq } = req;
    return fallbackReq;
  }

  chatCompletion(req: ChatRequest): Promise<ChatResult> {
    return this.withFallback(
      'chatCompletion',
      async () => {
        const result = await this.primary.chatCompletion(req);
        if (!result.text.trim()) throw new Error('primary returned empty visible text');
        return result;
      },
      async () => {
        const result = await this.fallback.chatCompletion(this.fallbackRequest(req));
        if (!result.text.trim()) throw new Error('fallback returned empty visible text');
        return result;
      },
      req.signal,
      req.model,
    );
  }

  scoreAutoEngage(req: ScoreAutoEngageRequest): Promise<AutoEngageScore> {
    return this.withFallback(
      'scoreAutoEngage',
      () => this.primary.scoreAutoEngage(req),
      () => this.fallback.scoreAutoEngage(this.fallbackRequest(req)),
      req.signal,
      req.model,
    );
  }

  jsonCompletion<T>(req: JsonRequest<T>): Promise<T | null> {
    return this.withFallback(
      'jsonCompletion',
      async () => {
        const result = await this.primary.jsonCompletion(req);
        if (result === null) throw new Error('primary returned no schema-valid JSON');
        return result;
      },
      async () => {
        const result = await this.fallback.jsonCompletion(this.fallbackRequest(req));
        if (result === null) throw new Error('fallback returned no schema-valid JSON');
        return result;
      },
      req.signal,
      req.model,
    );
  }

  private async doEmbed(texts: string[]): Promise<EmbeddingBatch> {
    const provider = this.primary.capabilities.embeddings ? this.primary : this.fallback;
    if (provider.embedBatch) return provider.embedBatch(texts);
    if (!provider.embed) throw new Error('embedding provider missing embed method');
    return { vectors: await provider.embed(texts) };
  }

  async *streamChatCompletion(req: ChatRequest): AsyncGenerator<string, ChatResult, void> {
    if (req.signal?.aborted) throw abortReason(req.signal);
    const key = circuitKey('streamChatCompletion', req.model);
    if (this.open(key)) {
      if (!this.canFallBack()) throw new Error('Primary model cooling down; no eligible fallback');
      return yield* this.validatedStream(
        this.fallback,
        this.fallbackRequest(req),
        'fallback stream',
      );
    }
    let yielded = false;
    try {
      const gen = this.validatedStream(this.primary, req, 'primary stream');
      let res = await gen.next();
      while (!res.done) {
        if (res.value) {
          yielded = true;
          yield res.value;
        }
        res = await gen.next();
      }
      if (req.signal?.aborted) throw abortReason(req.signal);
      this.close(key);
      return res.value;
    } catch (err) {
      if (req.signal?.aborted) throw abortReason(req.signal);
      if (err instanceof ModelBudgetExceeded || (err instanceof Error && err.name === 'AbortError'))
        throw err;
      this.notePrimaryFailure('streamChatCompletion', req.model, err);
      if (!this.canFallBack()) throw err;
      if (yielded) {
        // Restarting would duplicate already-visible text, but the next request must avoid the
        // provider that just died mid-stream.
        log.warn('primary stream failed after visible output');
        throw err;
      }
      log.warn('primary stream failed before output - falling back');
      return yield* this.validatedStream(
        this.fallback,
        this.fallbackRequest(req),
        'fallback stream',
      );
    }
  }

  private async *validatedStream(
    provider: LLMProvider,
    req: ChatRequest,
    label: string,
  ): AsyncGenerator<string, ChatResult, void> {
    const gen = provider.streamChatCompletion(req);
    let emitted = '';
    let next = await gen.next();
    while (!next.done) {
      req.signal?.throwIfAborted();
      if (next.value) {
        emitted += next.value;
        yield next.value;
      }
      next = await gen.next();
    }
    req.signal?.throwIfAborted();
    const result = next.value;
    const visible = result.text.trim() ? result.text : emitted;
    if (!visible.trim()) throw new Error(`${label} returned empty visible text`);
    if (!emitted && result.text) yield result.text;
    return result.text ? result : { ...result, text: emitted };
  }
}

function circuitKey(operation: string, model?: string): string {
  return JSON.stringify([operation, model ?? null]);
}

export function classifyLlmFailure(
  error: unknown,
): 'format' | 'service_unavailable' | 'quota' | 'unsupported' | 'transient' {
  const details = error as {
    status?: number;
    statusCode?: number;
    code?: string;
    cause?: { code?: string };
  };
  const message = error instanceof Error ? error.message : '';
  const code = details?.code ?? details?.cause?.code;
  const status =
    details?.status ??
    details?.statusCode ??
    Number(message.match(/\b(?:429|502|503|504)\b/u)?.[0]);
  if (/no schema-valid JSON|empty visible text|invalid JSON/i.test(message)) return 'format';
  if (status === 429 || /quota exceeded/i.test(message)) return 'quota';
  if (
    [502, 503, 504].includes(status) ||
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'].includes(code ?? '')
  )
    return 'service_unavailable';
  if (status === 404 || /not supported|unsupported model/i.test(message)) return 'unsupported';
  return 'transient';
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('LLM request aborted');
}
