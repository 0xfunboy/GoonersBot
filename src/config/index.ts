import { statSync } from 'node:fs';
import { isAbsolute, join as pathJoin } from 'node:path';
import { findTinyAsr, usableVoiceFile, type TinyAsrInstallation } from './tinyasr.js';
import type { Env, LLMProviderName } from './env.js';
import { getEnv } from './env.js';

export * from './env.js';
export * from './modes.js';
export * from './i18n.js';

/**
 * Resolved LLM provider configuration. `baseUrl`/`model` defaults depend on the provider.
 * Nothing here is hardcoded into business logic - these are config defaults only.
 */
export interface LLMConfig {
  /** Economy model imposed at the shared foreground boundary, including internal JSON turns. */
  freeModel?: string;
  provider: LLMProviderName;
  baseUrl: string;
  apiKey: string | undefined;
  model: string | undefined;
  visionModel: string | undefined;
  /** Optional separate endpoint for vision (e.g. an Ollama running llama3.2-vision). */
  visionBaseUrl: string | undefined;
  /** Optional full vision URL for routers that expose a dedicated endpoint. */
  visionEndpointUrl: string | undefined;
  visionApiKey: string | undefined;
  imageModel: string | undefined;
  transcriptionModel: string | undefined;
  ttsModel: string | undefined;
  /** uncensored model used for NSFW routing; undefined => NSFW routing disabled */
  nsfwModel: string | undefined;
  /** optional separate endpoint for the NSFW model; undefined => reuse the primary base/key */
  nsfwBaseUrl: string | undefined;
  nsfwApiKey: string | undefined;
  requestTimeoutMs: number;
  /** optional fallback chat endpoint used when the primary throws; undefined => no fallback */
  fallback: { baseUrl: string; apiKey: string | undefined; model: string } | undefined;
  /** Additional free-tier providers tried after the operator-configured fallback. */
  freeFallbacks: Array<{
    name: string;
    baseUrl: string;
    apiKey: string | undefined;
    model: string;
  }>;
}

/** Independent route used only for asynchronous lore/social extraction. */
export interface MiningLLMConfig {
  baseUrl: string;
  apiKey: string | undefined;
  model: string;
  maxRequestsPerMinute: number;
  maxTokensPerMinute: number;
  foregroundQuietMs: number;
  requestTimeoutMs: number;
}

export interface EmbeddingsConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string | undefined;
  model: string;
  fallbackModels: string[];
  dim: number;
  groupTopK: number;
  knowledgeTopK: number;
  newsTopK: number;
  minScore: number;
}

/** Resolve the optional fallback LLM endpoint (active only when base URL + model are set). */
function resolveFallback(env: Env): LLMConfig['fallback'] {
  if (!env.LLM_FALLBACK_BASE_URL || !env.LLM_FALLBACK_MODEL) return undefined;
  return {
    baseUrl: env.LLM_FALLBACK_BASE_URL.replace(/\/+$/, ''),
    apiKey: env.LLM_FALLBACK_API_KEY,
    model: env.LLM_FALLBACK_MODEL,
  };
}

function resolveFreeFallbacks(env: Env): LLMConfig['freeFallbacks'] {
  const endpoints: LLMConfig['freeFallbacks'] = [];
  let routerIndex = 0;
  for (const model of csv(env.LLM_ROUTER_FALLBACK_MODELS, [])) {
    const baseUrl = env.LLM_BASE_URL?.replace(/\/+$/, '');
    if (!baseUrl || model === env.LLM_MODEL) continue;
    routerIndex += 1;
    endpoints.push({
      name: `router-fallback-${routerIndex}`,
      baseUrl,
      apiKey: env.LLM_API_KEY,
      model,
    });
  }
  if (env.GROQ_API_KEY) {
    endpoints.push({
      name: 'groq-free',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: env.GROQ_API_KEY,
      model: env.GROQ_MODEL,
    });
  }
  if (env.GEMINI_API_KEY && env.GEMINI_MODEL) {
    endpoints.push({
      name: 'gemini-free',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
    });
  }
  if (env.OPENROUTER_API_KEY) {
    endpoints.push({
      name: 'openrouter-free',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL,
    });
  }
  if (env.CLOUDFLARE_AI_API_KEY && env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_MODEL) {
    endpoints.push({
      name: 'cloudflare-free',
      baseUrl: `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`,
      apiKey: env.CLOUDFLARE_AI_API_KEY,
      model: env.CLOUDFLARE_AI_MODEL,
    });
  }
  return endpoints;
}

/** Default base URLs per provider. These are examples/defaults, overridable via env. */
const PROVIDER_DEFAULT_BASE_URL: Record<LLMProviderName, string> = {
  solclawn: 'https://llm.solclawn.com/v1',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  ollama: 'http://127.0.0.1:11434/v1',
  custom_openai_compatible: 'http://127.0.0.1:8080/v1',
};

export function resolveLLMConfig(env: Env): LLMConfig {
  const provider = env.LLM_PROVIDER;

  // DeepSeek has its own dedicated env block; fall back to generic LLM_* otherwise.
  if (provider === 'deepseek') {
    const base = (env.DEEPSEEK_BASE_URL || PROVIDER_DEFAULT_BASE_URL.deepseek).replace(/\/+$/, '');
    const baseUrl = base.endsWith('/v1') ? base : `${base}/v1`;
    return {
      provider,
      baseUrl,
      apiKey: env.DEEPSEEK_API_KEY ?? env.LLM_API_KEY,
      model: env.DEEPSEEK_MODEL ?? env.LLM_MODEL,
      freeModel: env.FREE_LLM_MODEL,
      visionModel: env.LLM_VISION_MODEL,
      visionBaseUrl: env.LLM_VISION_BASE_URL,
      visionEndpointUrl: env.LLM_VISION_ENDPOINT_URL,
      visionApiKey: env.LLM_VISION_API_KEY,
      imageModel: env.LLM_IMAGE_MODEL,
      transcriptionModel: env.LLM_TRANSCRIPTION_MODEL,
      ttsModel: env.LLM_TTS_MODEL,
      nsfwModel: env.LLM_NSFW_MODEL,
      nsfwBaseUrl: env.LLM_NSFW_BASE_URL,
      nsfwApiKey: env.LLM_NSFW_API_KEY,
      requestTimeoutMs: env.LLM_REQUEST_TIMEOUT_MS,
      fallback: resolveFallback(env),
      freeFallbacks: resolveFreeFallbacks(env),
    };
  }

  const baseUrl = (env.LLM_BASE_URL || PROVIDER_DEFAULT_BASE_URL[provider]).replace(/\/+$/, '');
  return {
    provider,
    baseUrl,
    apiKey: env.LLM_API_KEY,
    model: env.LLM_MODEL,
    freeModel: env.FREE_LLM_MODEL,
    visionModel: env.LLM_VISION_MODEL,
    visionBaseUrl: env.LLM_VISION_BASE_URL,
    visionEndpointUrl: env.LLM_VISION_ENDPOINT_URL,
    visionApiKey: env.LLM_VISION_API_KEY,
    imageModel: env.LLM_IMAGE_MODEL,
    transcriptionModel: env.LLM_TRANSCRIPTION_MODEL,
    ttsModel: env.LLM_TTS_MODEL,
    nsfwModel: env.LLM_NSFW_MODEL,
    nsfwBaseUrl: env.LLM_NSFW_BASE_URL,
    nsfwApiKey: env.LLM_NSFW_API_KEY,
    requestTimeoutMs: env.LLM_REQUEST_TIMEOUT_MS,
    fallback: resolveFallback(env),
    freeFallbacks: resolveFreeFallbacks(env),
  };
}

export function resolveMiningLLMConfig(
  env: Env,
  primary: LLMConfig = resolveLLMConfig(env),
): MiningLLMConfig {
  return {
    baseUrl: (env.MINING_LLM_BASE_URL ?? primary.baseUrl).replace(/\/+$/, ''),
    apiKey: env.MINING_LLM_API_KEY ?? primary.apiKey,
    model: env.MINING_LLM_MODEL,
    maxRequestsPerMinute: env.MINING_LLM_MAX_REQUESTS_PER_MINUTE,
    maxTokensPerMinute: env.MINING_LLM_MAX_TOKENS_PER_MINUTE,
    foregroundQuietMs: env.MINING_LLM_FOREGROUND_QUIET_MS,
    requestTimeoutMs: env.MINING_LLM_REQUEST_TIMEOUT_MS,
  };
}

export function resolveEmbeddingsConfig(env: Env): EmbeddingsConfig {
  const fallbackBase = env.LLM_FALLBACK_BASE_URL;
  const primaryBase =
    env.LLM_PROVIDER === 'deepseek'
      ? (env.DEEPSEEK_BASE_URL || PROVIDER_DEFAULT_BASE_URL.deepseek).replace(/\/+$/, '') +
        (env.DEEPSEEK_BASE_URL?.endsWith('/v1') ? '' : '/v1')
      : env.LLM_BASE_URL || PROVIDER_DEFAULT_BASE_URL[env.LLM_PROVIDER];
  const fallbackModels = csv(env.EMBEDDING_FALLBACK_MODELS, []).filter(
    (model, index, list) => model !== env.EMBEDDING_MODEL && list.indexOf(model) === index,
  );
  return {
    enabled: env.EMBEDDINGS_ENABLED,
    baseUrl: (env.EMBEDDING_BASE_URL || fallbackBase || primaryBase).replace(/\/+$/, ''),
    apiKey: env.EMBEDDING_API_KEY ?? env.LLM_FALLBACK_API_KEY ?? env.LLM_API_KEY,
    model: env.EMBEDDING_MODEL,
    fallbackModels,
    dim: env.EMBEDDING_DIM,
    groupTopK: env.RAG_GROUP_TOPK,
    knowledgeTopK: env.RAG_KNOWLEDGE_TOPK,
    newsTopK: env.RAG_NEWS_TOPK,
    minScore: env.RAG_MIN_SCORE,
  };
}

/** Per-stage model + sampling config for the brain pipeline. Models fall back to the chat model. */
export interface BrainConfig {
  sceneModel: string | undefined;
  evaluatorEnabled: boolean;
  evaluatorModel: string | undefined;
  evaluatorTemperature: number;
  cortex: {
    enabled: boolean;
    model: string | undefined;
    temperature: number;
    maxTokens: number;
  };
  plannerModel: string | undefined;
  replyModel: string | undefined;
  rankerModel: string | undefined;
  sceneTemperature: number;
  plannerTemperature: number;
  replyTemperature: number;
  rankerTemperature: number;
  memoryTemperature: number;
  replyCandidateCount: number;
  replyMaxRegenerations: number;
  replyTopP: number;
  replyFrequencyPenalty: number;
  replyPresencePenalty: number;
  maxReplyChars: number;
  maxReplyLines: number;
}

export function resolveBrainConfig(env: Env): BrainConfig {
  const fallback = env.LLM_MODEL;
  return {
    sceneModel: env.SCENE_MODEL ?? fallback,
    evaluatorEnabled: env.REALISTIC_EVALUATOR_ENABLED,
    evaluatorModel: env.REALISTIC_EVALUATOR_MODEL ?? fallback,
    evaluatorTemperature: env.REALISTIC_EVALUATOR_TEMPERATURE,
    cortex: {
      enabled: env.CORTEX_LLM_ENABLED,
      model: env.CORTEX_MODEL ?? fallback,
      temperature: env.CORTEX_TEMPERATURE,
      maxTokens: env.CORTEX_MAX_TOKENS,
    },
    plannerModel: env.PLANNER_MODEL ?? fallback,
    replyModel: env.REPLY_MODEL ?? fallback,
    rankerModel: env.RANKER_MODEL ?? fallback,
    sceneTemperature: env.SCENE_TEMPERATURE,
    plannerTemperature: env.PLANNER_TEMPERATURE,
    replyTemperature: env.REPLY_TEMPERATURE,
    rankerTemperature: env.RANKER_TEMPERATURE,
    memoryTemperature: env.MEMORY_TEMPERATURE,
    replyCandidateCount: env.REPLY_CANDIDATE_COUNT,
    replyMaxRegenerations: env.REPLY_MAX_REGENERATIONS,
    replyTopP: env.REPLY_TOP_P,
    replyFrequencyPenalty: env.REPLY_FREQUENCY_PENALTY,
    replyPresencePenalty: env.REPLY_PRESENCE_PENALTY,
    maxReplyChars: env.MAX_REPLY_CHARS,
    maxReplyLines: env.MAX_REPLY_LINES,
  };
}

/** Resolved voice (TTS + STT) configuration with absolute tool paths and effective enable flags. */
export interface VoiceConfig {
  tts: {
    enabled: boolean;
    baseUrl: string | undefined;
    model: string;
    voice: string;
    apiKey: string | undefined;
    format: string;
    speed: number;
    maxChars: number;
    timeoutMs: number;
    tailPaddingMs: number;
    autoVoiceProbability: number;
    replyToVoice: boolean;
    ffmpegBin: string;
    ffmpegAvailable: boolean;
  };
  stt: {
    enabled: boolean;
    engine?: 'auto' | 'tinyasr' | 'whisper';
    tinyAsr?: TinyAsrInstallation;
    whisperAvailable?: boolean;
    whisperBin: string;
    whisperModel: string;
    ffmpegBin: string;
    language: string;
    threads: number;
    timeoutMs: number;
    transcribeAll: boolean;
  };
}

export function resolveVoiceConfig(env: Env): VoiceConfig {
  const resolve = (p: string): string => (isAbsolute(p) ? p : pathJoin(process.cwd(), p));

  const ffmpegBin = resolve(env.FFMPEG_BIN);
  const ffmpegAvailable = usableVoiceFile(ffmpegBin, true);
  const whisperBin = resolve(env.WHISPER_BIN);
  const whisperModel = resolve(env.WHISPER_MODEL);
  const engine = env.STT_ENGINE;
  const tinyAsr = engine === 'whisper' ? undefined : findTinyAsr(resolve(env.TINYASR_DIR));
  const whisperAvailable =
    engine !== 'tinyasr' && usableVoiceFile(whisperBin, true) && usableVoiceFile(whisperModel);

  // When TTS_FORMAT=opus the server returns Telegram-ready OGG/Opus, so the GoonersBot host needs
  // NO local ffmpeg for TTS (encoding is offloaded to the Kokoro server). Other formats transcode locally.
  const ttsNeedsFfmpeg = env.TTS_FORMAT !== 'opus';

  return {
    tts: {
      enabled: env.TTS_ENABLED && Boolean(env.TTS_BASE_URL) && (!ttsNeedsFfmpeg || ffmpegAvailable),
      baseUrl: env.TTS_BASE_URL ? env.TTS_BASE_URL.replace(/\/+$/, '') : undefined,
      model: env.TTS_MODEL,
      voice: env.TTS_VOICE,
      apiKey: env.TTS_API_KEY,
      format: env.TTS_FORMAT,
      speed: env.TTS_SPEED,
      maxChars: env.TTS_MAX_CHARS,
      timeoutMs: env.TTS_TIMEOUT_MS,
      tailPaddingMs: env.TTS_TAIL_PADDING_MS,
      autoVoiceProbability: env.TTS_AUTO_VOICE_PROBABILITY,
      replyToVoice: env.TTS_REPLY_TO_VOICE,
      ffmpegBin,
      ffmpegAvailable,
    },
    stt: {
      enabled: env.STT_ENABLED && ffmpegAvailable && (Boolean(tinyAsr) || whisperAvailable),
      engine,
      tinyAsr,
      whisperAvailable,
      whisperBin,
      whisperModel,
      ffmpegBin,
      language: env.STT_LANGUAGE,
      threads: env.STT_THREADS,
      timeoutMs: env.STT_TIMEOUT_MS,
      transcribeAll: env.STT_TRANSCRIBE_ALL,
    },
  };
}

/** Web/image grounding config (free SearXNG backend + vision-model reverse-image lookup). */
export interface SearchConfig {
  webEnabled: boolean;
  imageEnabled: boolean;
  searxngUrl: string | undefined;
  maxResults: number;
  timeoutMs: number;
}

export function resolveSearchConfig(env: Env): SearchConfig {
  return {
    webEnabled: env.WEB_SEARCH_ENABLED,
    imageEnabled: env.IMAGE_LOOKUP_ENABLED && env.WEB_SEARCH_ENABLED,
    searxngUrl: env.SEARXNG_URL ? env.SEARXNG_URL.replace(/\/+$/, '') : undefined,
    maxResults: env.WEB_SEARCH_MAX_RESULTS,
    timeoutMs: env.WEB_SEARCH_TIMEOUT_MS,
  };
}

export interface AmbientConfig {
  enabled: boolean;
  minDomainScore: number;
  maxDomains: number;
  maxFacts: number;
  maxFactsPerProvider: number;
  /** Whether any ambient provider may perform a network lookup at all. */
  allowNetwork: boolean;
  /** Per-chat gate on that network path, in seconds. */
  networkCooldownSeconds: number;
  /** Confidence rebate for the passive engagement gate on a domain the bot knows. */
  autoengageBonus: number;
  /** Hard ceiling on the whole recall step, so a slow source can never stall a reply. */
  deadlineMs: number;
  wikipedia: {
    enabled: boolean;
    language: string;
    timeoutMs: number;
    maxResponseBytes: number;
    cacheTtlHours: number;
  };
}

export function resolveAmbientConfig(env: Env): AmbientConfig {
  return {
    enabled: env.AMBIENT_RECALL_ENABLED,
    minDomainScore: Math.max(0.5, env.AMBIENT_MIN_DOMAIN_SCORE),
    maxDomains: Math.min(4, Math.max(1, env.AMBIENT_MAX_DOMAINS)),
    maxFacts: Math.min(6, Math.max(1, env.AMBIENT_MAX_FACTS)),
    maxFactsPerProvider: Math.min(4, Math.max(1, env.AMBIENT_MAX_FACTS_PER_PROVIDER)),
    allowNetwork: env.AMBIENT_ALLOW_NETWORK,
    networkCooldownSeconds: Math.max(10, env.AMBIENT_NETWORK_COOLDOWN_SECONDS),
    autoengageBonus: Math.min(0.4, Math.max(0, env.AMBIENT_AUTOENGAGE_BONUS)),
    deadlineMs: Math.max(250, env.AMBIENT_DEADLINE_MS),
    wikipedia: {
      enabled: env.AMBIENT_RECALL_ENABLED && env.AMBIENT_WIKIPEDIA_ENABLED,
      language: env.AMBIENT_WIKIPEDIA_LANGUAGE,
      timeoutMs: Math.max(1_000, env.AMBIENT_WIKIPEDIA_TIMEOUT_MS),
      maxResponseBytes: Math.max(16 * 1024, env.AMBIENT_WIKIPEDIA_MAX_RESPONSE_BYTES),
      cacheTtlHours: Math.max(1, env.AMBIENT_CACHE_TTL_HOURS),
    },
  };
}

export interface SocialStandingConfig {
  /** Track conduct toward the bot and let it soften with people who are kind. */
  enabled: boolean;
  /** Allow a grounded stance on a disputed claim. */
  stanceEnabled: boolean;
}

export function resolveSocialStandingConfig(env: Env): SocialStandingConfig {
  return {
    enabled: env.SOCIAL_STANDING_ENABLED,
    stanceEnabled: env.SOCIAL_STANDING_ENABLED && env.FACTUAL_STANCE_ENABLED,
  };
}

export interface AnimeConfig {
  /** Catalog answers (release status, latest episode, airing schedule) are available. */
  enabled: boolean;
  anilistUrl: string;
  /** Secondary MAL enrichment; the catalog stays fully functional when it is off or failing. */
  enrichmentEnabled: boolean;
  jikanUrl: string;
  timeoutMs: number;
  maxResponseBytes: number;
  refreshMinutes: number;
  maxCandidates: number;
  /** Consult SearXNG only when the source catalog itself could not resolve a title. */
  searchFallbackEnabled: boolean;
  follows: {
    enabled: boolean;
    pollMinutes: number;
    maxPerChat: number;
    batchSize: number;
  };
}

export function resolveAnimeConfig(env: Env): AnimeConfig {
  return {
    enabled: env.ANIME_KNOWLEDGE_ENABLED,
    anilistUrl: env.ANILIST_API_URL,
    enrichmentEnabled: env.ANIME_ENRICHMENT_ENABLED,
    jikanUrl: env.JIKAN_API_URL,
    timeoutMs: Math.max(1_000, env.ANIME_KNOWLEDGE_TIMEOUT_MS),
    maxResponseBytes: Math.max(16 * 1024, env.ANIME_KNOWLEDGE_MAX_RESPONSE_BYTES),
    refreshMinutes: Math.max(5, env.ANIME_KNOWLEDGE_REFRESH_MINUTES),
    maxCandidates: Math.min(10, Math.max(1, env.ANIME_KNOWLEDGE_MAX_CANDIDATES)),
    searchFallbackEnabled: env.ANIME_KNOWLEDGE_SEARCH_FALLBACK && env.WEB_SEARCH_ENABLED,
    follows: {
      enabled: env.ANIME_KNOWLEDGE_ENABLED && env.ANIME_FOLLOWS_ENABLED,
      pollMinutes: Math.max(5, env.ANIME_FOLLOW_POLL_MINUTES),
      maxPerChat: Math.max(1, env.ANIME_MAX_FOLLOWS_PER_CHAT),
      batchSize: Math.max(1, Math.min(100, env.ANIME_FOLLOW_BATCH_SIZE)),
    },
  };
}

/** Long-form anime acquisition; intentionally separate from the 180s generic link-media path. */
export interface AnimeArchiveConfig {
  enabled: boolean;
  bulkEnabled: boolean;
  maxDurationSeconds: number;
  maxDownloadBytes: number;
  /** Hard per-file Telegram upload ceiling. Archive delivery is strictly one episode = one file. */
  maxUploadBytes: number;
  /** Whole-series work is intentionally sequential to bound disk, network and Telegram pressure. */
  bulkConcurrency: 1;
  timeoutMs: number;
  offerTtlMinutes: number;
  maxRetries: number;
  tmpDir: string;
}

export function resolveAnimeArchiveConfig(env: Env): AnimeArchiveConfig {
  const resolve = (p: string): string => (isAbsolute(p) ? p : pathJoin(process.cwd(), p));
  return {
    enabled: env.ANIME_ARCHIVE_ENABLED,
    bulkEnabled: env.ANIME_ARCHIVE_ENABLED && env.ANIME_ARCHIVE_BULK_ENABLED,
    maxDurationSeconds: Math.min(6 * 60 * 60, Math.max(60, env.ANIME_ARCHIVE_MAX_DURATION_SECONDS)),
    maxDownloadBytes: Math.min(4_096, Math.max(1, env.ANIME_ARCHIVE_MAX_DOWNLOAD_MB)) * 1024 * 1024,
    maxUploadBytes: Math.min(2_000, Math.max(1, env.ANIME_ARCHIVE_MAX_UPLOAD_MB)) * 1024 * 1024,
    // This rollout promises exactly one episode on disk/in flight at a time. Ignore unsafe higher
    // values instead of silently changing resource pressure after an environment edit.
    bulkConcurrency: 1,
    timeoutMs: Math.min(2 * 60 * 60_000, Math.max(30_000, env.ANIME_ARCHIVE_TIMEOUT_MS)),
    offerTtlMinutes: Math.min(120, Math.max(1, env.ANIME_ARCHIVE_OFFER_TTL_MINUTES)),
    maxRetries: Math.min(5, Math.max(1, env.ANIME_ARCHIVE_MAX_RETRIES)),
    tmpDir: resolve(env.ANIME_ARCHIVE_TMP_DIR),
  };
}

/** Image-sending + autonomous-posting (news/waifu) config. */
export interface AutoConfig {
  imageSendEnabled: boolean;
  imageSendProbability: number;
  imageQueryPool: string[];
  autopostEnabled: boolean;
  autopostDefaultEnabled: boolean;
  autopostIntervalMinutes: number;
  autopostProbability: number;
  autopostImageRatio: number;
  generatedImageAutopostEnabled: boolean;
  generatedImageAutopostIntervalMinutes: number;
  generatedImageAutopostProbability: number;
  rssFeeds: string[];
  newsMaxAgeHours: number;
}

const DEFAULT_IMAGE_QUERIES = [
  'anime waifu',
  'cute anime girl',
  'anime girl wallpaper',
  'best girl anime',
  'kawaii anime girl art',
  'anime aesthetic girl',
];

// Domain-pure tech, AI, IT/TLC, cybersecurity, quality cinema/TV, and videogames feeds
// (reliable pubDate, frequent updates, no generalist politics/crime/migration cronaca).
const DEFAULT_RSS_FEEDS = [
  // Cybersecurity
  'https://feeds.feedburner.com/TheHackersNews',
  'https://www.bleepingcomputer.com/feed/',
  'https://krebsonsecurity.com/feed/',
  // AI
  'https://techcrunch.com/category/artificial-intelligence/feed/',
  'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml',
  // IT & TLC
  'https://arstechnica.com/feed/',
  'https://www.punto-informatico.it/feed/',
  'https://www.hwupgrade.it/rss_news.xml',
  'https://www.dday.it/rss',
  // Cinema & Serie TV (qualità/industria)
  'https://www.indiewire.com/feed/',
  'https://variety.com/v/film/feed/',
  'https://variety.com/v/tv/feed/',
  'https://www.hollywoodreporter.com/c/movies/feed/',
  'https://www.badtaste.it/tv/feed/',
  // Videogiochi
  'https://www.eurogamer.net/feed',
  'https://www.pcgamer.com/rss/',
  'https://www.spaziogames.it/feed',
];

function csv(value: string | undefined, fallback: string[]): string[] {
  if (!value) return fallback;
  const list = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : fallback;
}

export function resolveAutoConfig(env: Env): AutoConfig {
  return {
    imageSendEnabled: env.IMAGE_SEND_ENABLED,
    imageSendProbability: env.IMAGE_SEND_PROBABILITY,
    imageQueryPool: csv(env.IMAGE_QUERY_POOL, DEFAULT_IMAGE_QUERIES),
    autopostEnabled: env.AUTOPOST_ENABLED,
    autopostDefaultEnabled: env.AUTOPOST_DEFAULT_ENABLED,
    autopostIntervalMinutes: env.AUTOPOST_INTERVAL_MINUTES,
    autopostProbability: env.AUTOPOST_PROBABILITY,
    autopostImageRatio: env.AUTOPOST_IMAGE_RATIO,
    generatedImageAutopostEnabled: env.GENERATED_IMAGE_AUTOPOST_ENABLED,
    generatedImageAutopostIntervalMinutes: env.GENERATED_IMAGE_AUTOPOST_INTERVAL_MINUTES,
    generatedImageAutopostProbability: env.GENERATED_IMAGE_AUTOPOST_PROBABILITY,
    rssFeeds: csv(env.RSS_FEEDS, DEFAULT_RSS_FEEDS),
    newsMaxAgeHours: env.NEWS_MAX_AGE_HOURS,
  };
}

export interface StableDiffusionConfig {
  enabled: boolean;
  apiUrl: string;
  animeModel: string;
  realisticModel: string;
  nsfwModel: string;
  negativePrompt: string;
  steps: number;
  width: number;
  height: number;
  cfgScale: number;
  timeoutMs: number;
  queueTimeoutMs: number;
  queuePollMs: number;
  controlNet: {
    enabled: boolean;
    openPoseModel: string;
    weight: number;
    processorResolution: number;
  };
  models: Record<string, string>;
}

export function resolveStableDiffusionConfig(env: Env): StableDiffusionConfig {
  const models: Record<string, string> = {
    pony: env.SD_ANIME_MODEL,
    anime: env.SD_ANIME_MODEL,
    realistic: env.SD_MODEL ?? env.SD_REALISTIC_MODEL,
    nsfw: env.SD_NSFW_MODEL,
  };
  if (env.SD_EXTRA_MODELS) {
    try {
      const trimmed = env.SD_EXTRA_MODELS.trim();
      if (trimmed.startsWith('{')) {
        Object.assign(models, JSON.parse(trimmed));
      } else {
        for (const pair of trimmed.split(',')) {
          const [key, val] = pair.split(':').map((s) => s.trim());
          if (key && val) models[key.toLowerCase()] = val;
        }
      }
    } catch {
      // Ignore parse errors on extra models
    }
  }

  return {
    enabled: env.SD_ENABLED && Boolean(env.SD_API_URL),
    apiUrl: env.SD_API_URL.replace(/\/+$/, ''),
    animeModel: env.SD_ANIME_MODEL,
    realisticModel: env.SD_MODEL ?? env.SD_REALISTIC_MODEL,
    nsfwModel: env.SD_NSFW_MODEL,
    negativePrompt: env.SD_NEGATIVE_PROMPT,
    steps: env.SD_STEPS,
    width: env.SD_WIDTH,
    height: env.SD_HEIGHT,
    cfgScale: env.SD_CFG_SCALE,
    timeoutMs: env.SD_TIMEOUT_MS,
    queueTimeoutMs: env.SD_QUEUE_TIMEOUT_MS,
    queuePollMs: env.SD_QUEUE_POLL_MS,
    controlNet: {
      enabled: env.SD_CONTROLNET_ENABLED,
      openPoseModel: env.SD_CONTROLNET_OPENPOSE_MODEL,
      weight: env.SD_CONTROLNET_WEIGHT,
      processorResolution: env.SD_CONTROLNET_PROCESSOR_RESOLUTION,
    },
    models,
  };
}

export interface ComfyUiConfig {
  enabled: boolean;
  apiUrl: string;
  diffusionModel: string;
  textEncoder: string;
  vae: string;
  steps: number;
  cfgScale: number;
  sampler: string;
  scheduler: string;
  timeoutMs: number;
}

export function resolveComfyUiConfig(env: Env): ComfyUiConfig {
  return {
    enabled: env.COMFYUI_ENABLED && Boolean(env.COMFYUI_API_URL),
    apiUrl: env.COMFYUI_API_URL.replace(/\/+$/, ''),
    diffusionModel: env.COMFYUI_DIFFUSION_MODEL,
    textEncoder: env.COMFYUI_TEXT_ENCODER,
    vae: env.COMFYUI_VAE,
    steps: env.COMFYUI_STEPS,
    cfgScale: env.COMFYUI_CFG,
    sampler: env.COMFYUI_SAMPLER,
    scheduler: env.COMFYUI_SCHEDULER,
    timeoutMs: env.COMFYUI_TIMEOUT_MS,
  };
}

/** Agnes AI remote generation (image primary + video), served by the router's OpenAI-compatible API. */
export interface AgnesImageConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string | undefined;
  model: string;
  timeoutMs: number;
  maxBytes: number;
}

export interface AgnesVideoConfig extends AgnesImageConfig {
  /** minimum gap between two video requests (upstream allows 1/min) */
  minIntervalMs: number;
}

export interface AgnesConfig {
  image: AgnesImageConfig;
  video: AgnesVideoConfig;
}

export function resolveAgnesConfig(env: Env): AgnesConfig {
  // Accept a base with or without the /v1 suffix; the providers append the full path themselves.
  const baseUrl = (env.AGNES_BASE_URL ?? env.LLM_BASE_URL ?? '')
    .replace(/\/+$/, '')
    .replace(/\/v1$/, '');
  const apiKey = env.AGNES_API_KEY ?? env.LLM_API_KEY;
  return {
    image: {
      enabled: env.AGNES_IMAGE_ENABLED && Boolean(baseUrl),
      baseUrl,
      apiKey,
      model: env.AGNES_IMAGE_MODEL,
      timeoutMs: env.AGNES_IMAGE_TIMEOUT_MS,
      maxBytes: env.AGNES_IMAGE_MAX_MB * 1024 * 1024,
    },
    video: {
      enabled: env.AGNES_VIDEO_ENABLED && Boolean(baseUrl),
      baseUrl,
      apiKey,
      model: env.AGNES_VIDEO_MODEL,
      timeoutMs: env.AGNES_VIDEO_TIMEOUT_MS,
      maxBytes: env.AGNES_VIDEO_MAX_MB * 1024 * 1024,
      minIntervalMs: env.AGNES_VIDEO_MIN_INTERVAL_MS,
    },
  };
}

/** Music fetcher (/sing /play + natural language) config. */
export interface MusicConfig {
  enabled: boolean;
  ytdlpBin: string;
  ffmpegBin: string;
  ffmpegAvailable: boolean;
  maxDurationSeconds: number;
  timeoutMs: number;
  proxy: string | undefined;
}

export function resolveMusicConfig(env: Env): MusicConfig {
  const resolve = (p: string): string => (isAbsolute(p) ? p : pathJoin(process.cwd(), p));
  const exists = (p: string): boolean => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const ffmpegBin = resolve(env.FFMPEG_BIN);
  const ffmpegAvailable = exists(ffmpegBin);
  const ytdlpBin = resolve(env.YTDLP_BIN);
  return {
    enabled: env.MUSIC_ENABLED && ffmpegAvailable && exists(ytdlpBin),
    ytdlpBin,
    ffmpegBin,
    ffmpegAvailable,
    maxDurationSeconds: env.MUSIC_MAX_DURATION_SECONDS,
    timeoutMs: env.MUSIC_TIMEOUT_MS,
    proxy: env.MUSIC_PROXY,
  };
}

/** Link-media rehost (download media from posted URLs, re-upload as Telegram attachments). */
export interface LinkMediaConfig {
  enabled: boolean;
  autoRehost: boolean;
  aiCommentEnabled: boolean;
  commentOnlyWhenAddressed: boolean;
  maxUrlsPerMessage: number;
  maxMediaPerUrl: number;
  maxDownloadBytes: number;
  maxUploadBytes: number;
  maxDurationSeconds: number;
  aiMaxDurationSeconds: number;
  timeoutMs: number;
  chatCooldownSeconds: number;
  userCooldownSeconds: number;
  tmpDir: string;
  allowedHosts: string[];
  blockedHosts: string[];
  nsfwAllow: boolean;
  cookies: {
    default: string | undefined;
    instagram: string | undefined;
    tiktok: string | undefined;
    facebook: string | undefined;
    x: string | undefined;
    youtube: string | undefined;
  };
  extraYtdlpHosts: string[];
  ytdlpImpersonate: string | undefined;
  ytdlpJsRuntime: string;
  bwrapBin: string | undefined;
  proxy: string | undefined;
  cacheTtlDays: number;
  ffmpegBin: string;
  ffmpegAvailable: boolean;
  ytdlpBin: string;
  ytdlpAvailable: boolean;
  userAgent: string;
}

const LINK_MEDIA_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export function resolveLinkMediaConfig(env: Env): LinkMediaConfig {
  const resolve = (p: string): string => (isAbsolute(p) ? p : pathJoin(process.cwd(), p));
  const exists = (p: string): boolean => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const ffmpegBin = resolve(env.FFMPEG_BIN);
  const ffmpegAvailable = exists(ffmpegBin);
  const ytdlpBin = resolve(env.YTDLP_BIN);
  const bwrapBin = resolve(env.LINK_MEDIA_BWRAP_BIN);
  const isolateYtdlp = env.LINK_MEDIA_YTDLP_NETWORK_ISOLATION;
  const ytdlpAvailable = exists(ytdlpBin) && (!isolateYtdlp || exists(bwrapBin));
  const sharedCookies = env.LINK_MEDIA_COOKIES_FILE
    ? resolve(env.LINK_MEDIA_COOKIES_FILE)
    : undefined;
  return {
    enabled: env.LINK_MEDIA_ENABLED && ffmpegAvailable,
    autoRehost: env.LINK_MEDIA_AUTO_REHOST,
    aiCommentEnabled: env.LINK_MEDIA_AI_COMMENT_ENABLED,
    commentOnlyWhenAddressed: env.LINK_MEDIA_COMMENT_ONLY_WHEN_ADDRESSED,
    maxUrlsPerMessage: env.LINK_MEDIA_MAX_URLS_PER_MESSAGE,
    maxMediaPerUrl: env.LINK_MEDIA_MAX_MEDIA_PER_URL,
    maxDownloadBytes: env.LINK_MEDIA_MAX_DOWNLOAD_MB * 1024 * 1024,
    maxUploadBytes: env.LINK_MEDIA_MAX_UPLOAD_MB * 1024 * 1024,
    maxDurationSeconds: env.LINK_MEDIA_MAX_DURATION_SECONDS,
    aiMaxDurationSeconds: env.LINK_MEDIA_AI_MAX_DURATION_SECONDS,
    timeoutMs: env.LINK_MEDIA_TIMEOUT_MS,
    chatCooldownSeconds: env.LINK_MEDIA_CHAT_COOLDOWN_SECONDS,
    userCooldownSeconds: env.LINK_MEDIA_USER_COOLDOWN_SECONDS,
    tmpDir: resolve(env.LINK_MEDIA_TMP_DIR),
    allowedHosts: csv(env.LINK_MEDIA_ALLOWED_HOSTS, []),
    blockedHosts: csv(env.LINK_MEDIA_BLOCKED_HOSTS, []),
    nsfwAllow: env.LINK_MEDIA_NSFW_ALLOW,
    cookies: {
      default: sharedCookies,
      instagram: env.LINK_MEDIA_COOKIES_INSTAGRAM,
      tiktok: env.LINK_MEDIA_COOKIES_TIKTOK,
      facebook: env.LINK_MEDIA_COOKIES_FACEBOOK,
      x: env.LINK_MEDIA_COOKIES_X,
      youtube: env.LINK_MEDIA_COOKIES_YOUTUBE,
    },
    extraYtdlpHosts: csv(env.LINK_MEDIA_EXTRA_YTDLP_HOSTS, []),
    ytdlpImpersonate: env.LINK_MEDIA_YTDLP_IMPERSONATE,
    ytdlpJsRuntime: env.LINK_MEDIA_YTDLP_JS_RUNTIME ?? `node:${process.execPath}`,
    bwrapBin: isolateYtdlp ? bwrapBin : undefined,
    proxy: env.LINK_MEDIA_PROXY,
    cacheTtlDays: env.LINK_MEDIA_CACHE_TTL_DAYS,
    ffmpegBin,
    ffmpegAvailable,
    ytdlpBin,
    ytdlpAvailable,
    userAgent: LINK_MEDIA_USER_AGENT,
  };
}

export interface EmailConfig {
  ownerTelegramId: number | undefined;
  enabled: boolean;
  canReceive: boolean;
  canSend: boolean;
  address: string | undefined;
  displayName: string;
  imap: {
    host: string | undefined;
    port: number;
    secure: boolean;
    user: string | undefined;
    pass: string | undefined;
  };
  smtp: {
    host: string | undefined;
    port: number;
    secure: boolean;
    user: string | undefined;
    pass: string | undefined;
  };
  pollIntervalSeconds: number;
  auditHandle: string | undefined;
  auditChatId: number | undefined;
}

export function resolveEmailConfig(env: Env): EmailConfig {
  const address = env.EMAIL_ADDRESS?.trim() || undefined;
  const imapHost = env.EMAIL_IMAP_HOST?.trim() || undefined;
  const imapUser = env.EMAIL_IMAP_USER?.trim() || address;
  const imapPass = env.EMAIL_IMAP_PASS;
  const smtpHost = env.EMAIL_SMTP_HOST?.trim() || undefined;
  const smtpUser = env.EMAIL_SMTP_USER?.trim() || address;
  const smtpPass = env.EMAIL_SMTP_PASS;
  const ownerTelegramId = env.EMAIL_OWNER_TELEGRAM_ID;
  const authorized = Boolean(
    env.EMAIL_ENABLED &&
    ownerTelegramId &&
    (!env.EMAIL_AUDIT_CHAT_ID || env.EMAIL_AUDIT_CHAT_ID === ownerTelegramId),
  );
  const canReceive = Boolean(authorized && address && imapHost && imapUser && imapPass);
  const canSend = Boolean(authorized && address && smtpHost && smtpUser && smtpPass);
  return {
    ownerTelegramId,
    enabled: Boolean(authorized && address && (canReceive || canSend)),
    canReceive,
    canSend,
    address,
    displayName: env.EMAIL_DISPLAY_NAME.trim() || env.BOT_DISPLAY_NAME || 'Gooneuro',
    imap: {
      host: imapHost,
      port: env.EMAIL_IMAP_PORT,
      secure: env.EMAIL_IMAP_SECURE,
      user: imapUser,
      pass: imapPass,
    },
    smtp: {
      host: smtpHost,
      port: env.EMAIL_SMTP_PORT,
      secure: env.EMAIL_SMTP_SECURE,
      user: smtpUser,
      pass: smtpPass,
    },
    pollIntervalSeconds: Math.max(30, env.EMAIL_POLL_INTERVAL_SECONDS),
    auditHandle: env.EMAIL_AUDIT_HANDLE?.trim() || undefined,
    auditChatId: env.EMAIL_AUDIT_CHAT_ID,
  };
}

export interface AppConfig {
  env: Env;
  imageBackend: 'comfyui' | 'stablediffusion';
  llm: LLMConfig;
  miningLlm: MiningLLMConfig;
  embeddings: EmbeddingsConfig;
  brain: BrainConfig;
  voice: VoiceConfig;
  search: SearchConfig;
  auto: AutoConfig;
  stableDiffusion: StableDiffusionConfig;
  comfyUi: ComfyUiConfig;
  agnes: AgnesConfig;
  music: MusicConfig;
  linkMedia: LinkMediaConfig;
  anime: AnimeConfig;
  animeArchive: AnimeArchiveConfig;
  ambient: AmbientConfig;
  standing: SocialStandingConfig;
  email: EmailConfig;
}

export function loadConfig(): AppConfig {
  const env = getEnv();
  const llm = resolveLLMConfig(env);
  return {
    env,
    imageBackend: env.IMAGE_BACKEND,
    llm,
    miningLlm: resolveMiningLLMConfig(env, llm),
    embeddings: resolveEmbeddingsConfig(env),
    brain: resolveBrainConfig(env),
    voice: resolveVoiceConfig(env),
    search: resolveSearchConfig(env),
    auto: resolveAutoConfig(env),
    stableDiffusion: resolveStableDiffusionConfig(env),
    comfyUi: resolveComfyUiConfig(env),
    agnes: resolveAgnesConfig(env),
    music: resolveMusicConfig(env),
    linkMedia: resolveLinkMediaConfig(env),
    anime: resolveAnimeConfig(env),
    animeArchive: resolveAnimeArchiveConfig(env),
    ambient: resolveAmbientConfig(env),
    standing: resolveSocialStandingConfig(env),
    email: resolveEmailConfig(env),
  };
}
