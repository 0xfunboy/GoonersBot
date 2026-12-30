import type { EmbeddingBatch } from '../../rag/types.js';
/**
 * LLM provider abstraction.
 *
 * Replaces the original `omnimodkit` (OpenAI-only, hardcoded) with a capability-aware interface
 * so GoonersBot can swap backends via env. If a provider lacks a capability, callers fail
 * gracefully (clean message, log) instead of crashing the bot.
 */

export interface ProviderCapabilities {
  chat: boolean;
  vision: boolean;
  transcription: boolean;
  imageGeneration: boolean;
  tts: boolean;
  embeddings: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** estimated when the backend does not return usage */
  estimated: boolean;
}

export interface ChatResult {
  text: string;
  usage: TokenUsage;
  model: string;
  /** OpenAI-compatible finish reason when the upstream exposes one. */
  finishReason?: 'stop' | 'length' | 'content_filter';
}

export interface ChatRequest {
  stage?: import('./requestContext.js').LlmStage;
  system?: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  /** override the default chat model */
  model?: string;
  /** Internal structured-output hint for OpenAI-compatible chat surfaces. */
  responseFormat?: { type: 'json_object' };
  /** Cooperative cancellation supplied by the action orchestrator. */
  signal?: AbortSignal;
}

export interface VisionRequest {
  system?: string;
  prompt: string;
  imageBase64: string;
  imageMime: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface TranscribeRequest {
  audio: Buffer;
  mime: string;
  fileName?: string;
  signal?: AbortSignal;
}

export interface ImageRequest {
  prompt: string;
  size?: string;
  signal?: AbortSignal;
}

export interface ImageResult {
  /** a URL or a data URL; consumers handle both */
  url?: string;
  /** raw image bytes when the backend returns base64 */
  buffer?: Buffer;
  model: string;
  /** Concrete backend identity, kept separate from the operator-defined model/checkpoint name. */
  provider?: 'agnes' | 'pony' | 'llm';
  /** Best-effort media type for raw bytes. Consumers still verify/sniff untrusted results. */
  mime?: string;
  /** Internal attempts used to produce the delivered artifact; one user action may retry. */
  generationAttempts?: number;
  /** Vision inspections performed by generated-image QA. */
  qaVisionCalls?: number;
  /** Final QA score on the 0..100 scale, when inspection succeeded. */
  qaScore?: number;
}

export type AutoEngageRisk = 'low' | 'medium' | 'high';

export interface AutoEngageScore {
  shouldReply: boolean;
  confidence: number; // 0..1
  reason: string;
  suggestedTone: string;
  risk: AutoEngageRisk;
}

export interface ScoreAutoEngageRequest {
  /** the fully-composed scoring prompt (built by prompts/) */
  prompt: string;
  system?: string;
  /** Optional fast model dedicated to the passive decision gate. */
  model?: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

/** A schema-validated JSON request. The provider parses + zod-validates + repairs once. */
export interface JsonRequest<T> {
  stage?: import('./requestContext.js').LlmStage;
  system?: string;
  prompt: string;
  schema: import('zod').ZodType<T>;
  /** Human-readable contract added beside the generated JSON Schema. */
  schemaHint?: string;
  /**
   * Disable the generated JSON Schema when a compact, complete schemaHint already describes the
   * contract. This is useful for token-constrained local mining models; validation remains strict.
   */
  includeGeneratedSchema?: boolean;
  /** Lossless field normalization applied before validation (never JSON repair). */
  normalizeCandidate?: (candidate: unknown) => unknown;
  temperature?: number;
  model?: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

/**
 * The capability methods are optional at runtime: a provider exposes `capabilities` and may
 * omit unsupported methods. `chatCompletion` and the reasoning helper `scoreAutoEngage` build on
 * chat and are always available when `chat` is true.
 */
export interface LLMProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;

  chatCompletion(req: ChatRequest): Promise<ChatResult>;
  /** Streaming variant; yields incremental text chunks. */
  streamChatCompletion(req: ChatRequest): AsyncGenerator<string, ChatResult, void>;

  visionCompletion?(req: VisionRequest): Promise<ChatResult>;
  transcribeAudio?(req: TranscribeRequest): Promise<string>;
  generateImage?(req: ImageRequest): Promise<ImageResult>;
  embedBatch?(texts: string[]): Promise<EmbeddingBatch>;
  embed?(texts: string[]): Promise<number[][]>;

  scoreAutoEngage(req: ScoreAutoEngageRequest): Promise<AutoEngageScore>;

  /**
   * Call the model, parse JSON, validate against a zod schema, repair once on failure.
   * Returns null if it ultimately can't produce valid JSON (callers fall back gracefully).
   */
  jsonCompletion<T>(req: JsonRequest<T>): Promise<T | null>;
}

/** Raised when a capability is requested that the active provider does not support. */
export class CapabilityUnavailableError extends Error {
  constructor(public readonly capability: keyof ProviderCapabilities) {
    super(`LLM capability not available: ${capability}`);
    this.name = 'CapabilityUnavailableError';
  }
}
