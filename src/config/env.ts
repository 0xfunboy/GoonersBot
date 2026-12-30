import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

loadDotenv();

/**
 * Coerce common truthy/falsy string env values into booleans.
 */
const boolFromString = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return def;
      return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
    });

const intFromString = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return def;
      const n = Number.parseInt(v, 10);
      return Number.isNaN(n) ? def : n;
    });

const floatFromString = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return def;
      const n = Number.parseFloat(v);
      return Number.isNaN(n) ? def : n;
    });

const optStr = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const csvHandles = z
  .string()
  .optional()
  .transform((v): string[] | null => {
    if (v === undefined) return null;
    const trimmed = v.trim();
    if (trimmed === '' || trimmed === '*') return null; // null => no restriction
    return trimmed
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h.length > 0)
      .map((h) => (h.startsWith('@') ? h : `@${h}`));
  });

const csvNumbers = z
  .string()
  .optional()
  .transform((v): number[] =>
    (v ?? '')
      .split(',')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n)),
  );

const strictCsvTelegramIds = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean),
  )
  .pipe(
    z.array(
      z
        .string()
        .regex(/^[1-9]\d*$/, 'Telegram IDs must contain digits only')
        .transform((token) => Number(token))
        .refine(
          (value) => Number.isSafeInteger(value) && value > 0,
          'Telegram ID must be a positive safe integer',
        ),
    ),
  )
  .transform((values) => [...new Set(values)]);

/**
 * Provider enum kept open via `custom_openai_compatible` for arbitrary backends.
 */
export const llmProviderEnum = z.enum([
  'solclawn',
  'openai',
  'deepseek',
  'ollama',
  'custom_openai_compatible',
]);

export type LLMProviderName = z.infer<typeof llmProviderEnum>;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Telegram
  TELEGRAM_BOT_TOKEN: z.string().min(1, 'TELEGRAM_BOT_TOKEN is required'),
  /** Optional self-hosted Telegram Bot API root, e.g. http://127.0.0.1:8081. */
  TELEGRAM_API_ROOT: optStr.pipe(z.string().url().optional()),
  BOT_USERNAME: z.string().default('GoonersBot'),
  BOT_DISPLAY_NAME: z.string().default('Gooneuro'),
  // Durable ingress is acknowledged before slow handlers run. Keep the first rollout bounded so
  // one media job cannot starve unrelated conversations; increase only after measuring the host.
  TELEGRAM_INGRESS_CONCURRENCY: intFromString(4).refine(
    (value) => Number.isInteger(value) && value >= 1 && value <= 64,
    'TELEGRAM_INGRESS_CONCURRENCY must be between 1 and 64',
  ),
  TELEGRAM_INGRESS_QUEUE_MAX: intFromString(256).refine(
    (value) => Number.isInteger(value) && value >= 4 && value <= 10_000,
    'TELEGRAM_INGRESS_QUEUE_MAX must be between 4 and 10000',
  ),
  TELEGRAM_INGRESS_QUEUE_BYTES: intFromString(32 * 1024 * 1024).refine(
    (value) => Number.isInteger(value) && value >= 1_048_576 && value <= 1_073_741_824,
    'TELEGRAM_INGRESS_QUEUE_BYTES must be between 1 MiB and 1 GiB',
  ),
  TELEGRAM_INGRESS_LEASE_MS: intFromString(300_000).refine(
    (value) => Number.isInteger(value) && value >= 10_000 && value <= 3_600_000,
    'TELEGRAM_INGRESS_LEASE_MS must be between 10000 and 3600000',
  ),
  TELEGRAM_INGRESS_RETENTION_DAYS: intFromString(30).refine(
    (value) => Number.isInteger(value) && value >= 1 && value <= 365,
    'TELEGRAM_INGRESS_RETENTION_DAYS must be between 1 and 365',
  ),

  // Access control (handles normalized to @handle; null => unrestricted)
  ALLOWED_HANDLES: csvHandles,
  ADMIN_HANDLES: csvHandles,
  ADMIN_TELEGRAM_IDS: strictCsvTelegramIds,
  ALLOWED_TELEGRAM_IDS: strictCsvTelegramIds,

  // Approval gate: only bot admins, approved user ids, or approved chat ids get the model, media
  // generation and link-media. Everyone else (incl. private DMs) is limited to tos/terms/help and
  // receives the "request approval" notice. The JSON store is seeded from these ids on first run.
  APPROVED_CHATS: csvNumbers,
  ROLLOUT_CHAT_IDS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(
      z.array(
        z
          .string()
          .regex(/^-?[1-9]\d*$/)
          .transform(Number)
          .pipe(z.number().int().safe()),
      ),
    ),
  ROLLOUT_SPEECH_PERCENT: z.coerce.number().int().min(0).max(100).default(100),
  ROLLOUT_CORTEX_PERCENT: z.coerce.number().int().min(0).max(100).default(100),
  ROLLOUT_MINING_PERCENT: z.coerce.number().int().min(0).max(100).default(100),
  ROLLOUT_BACKGROUND_PERCENT: z.coerce.number().int().min(0).max(100).default(100),
  APPROVED_USERS: csvNumbers,
  APPROVED_STORE_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'data/approved.json')),

  // MongoDB
  MONGO_URI: z.string().default('mongodb://127.0.0.1:27017/goonerbot'),
  MONGO_DB: z.string().default('goonerbot'),

  // LLM provider selection
  LLM_PROVIDER: llmProviderEnum.default('ollama'),
  LLM_BASE_URL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
  // Dedicated, quota-independent continuous-memory route. It defaults to the main endpoint/key
  // but never forwards the chat-plan header, so an explicit mining model cannot be remapped by the
  // conversational Free/Plus/Pro policy.
  MINING_LLM_BASE_URL: optStr,
  MINING_LLM_API_KEY: optStr,
  MINING_LLM_MODEL: z.string().min(1).default('gemma-4-31b-it'),
  MINING_LLM_MAX_REQUESTS_PER_MINUTE: intFromString(3).refine(
    (value) => Number.isInteger(value) && value >= 1,
    'MINING_LLM_MAX_REQUESTS_PER_MINUTE must be an integer >= 1',
  ),
  // Gemma 31B exposes 16K TPM. Keep a safety margin for router accounting/tokenizer variance.
  MINING_LLM_MAX_TOKENS_PER_MINUTE: intFromString(15_000).refine(
    (value) => Number.isInteger(value) && value >= 1,
    'MINING_LLM_MAX_TOKENS_PER_MINUTE must be an integer >= 1',
  ),
  MINING_LLM_FOREGROUND_QUIET_MS: intFromString(15_000),
  // A queued 31B background model can legitimately need more than the interactive 60s budget.
  // This route never blocks Telegram replies, so favour completion over abort/retry churn.
  MINING_LLM_REQUEST_TIMEOUT_MS: intFromString(180_000),
  // Economy model used for every LLM turn in Free groups. It must be exposed by LLM_BASE_URL.
  // This is deliberately separate from LLM_MODEL so Free traffic never consumes the premium route.
  FREE_LLM_MODEL: z.string().min(1).default('gemma-4-26b-a4b-it'),
  LLM_VISION_MODEL: z.string().optional(),
  // Vision usually lives on a different backend (solclawn has no vision). Point these at a
  // vision-capable Ollama (e.g. llama3.2-vision). Empty => vision reuses LLM_BASE_URL/LLM_API_KEY.
  LLM_VISION_BASE_URL: z.string().optional(),
  // Optional full vision endpoint. Use this for routers that expose a dedicated /v1/vision route
  // instead of OpenAI-style /chat/completions.
  LLM_VISION_ENDPOINT_URL: optStr,
  LLM_VISION_API_KEY: z.string().optional(),
  LLM_IMAGE_MODEL: z.string().optional(),
  LLM_TRANSCRIPTION_MODEL: z.string().optional(),
  LLM_TTS_MODEL: z.string().optional(),
  LLM_REQUEST_TIMEOUT_MS: intFromString(60_000),
  // Fallback LLM endpoint (used for chat/reasoning when the primary throws): e.g. local
  // Ollama gpt-oss on the GPU box. Active when BASE_URL + MODEL are both set.
  LLM_FALLBACK_BASE_URL: z.string().optional(),
  LLM_FALLBACK_API_KEY: z.string().optional(),
  LLM_FALLBACK_MODEL: z.string().optional(),
  // Alternative models exposed by the same OpenAI-compatible gateway. They reuse the primary
  // URL/key and are tried in order when preceding routes are unavailable or quota-exhausted.
  LLM_ROUTER_FALLBACK_MODELS: z.string().default(''),
  // Optional no-cost OpenAI-compatible fallback pool. Endpoints are only activated when their
  // key (and Cloudflare account id) is present. Model ids stay configurable because free catalogs
  // and quotas change frequently.
  GROQ_API_KEY: optStr,
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  GEMINI_API_KEY: optStr,
  GEMINI_MODEL: optStr,
  OPENROUTER_API_KEY: optStr,
  OPENROUTER_MODEL: z.string().default('openrouter/free'),
  CLOUDFLARE_AI_API_KEY: optStr,
  CLOUDFLARE_ACCOUNT_ID: optStr,
  CLOUDFLARE_AI_MODEL: optStr,

  // Embeddings (semantic RAG): Gemini embeddings via GemRouter (primary + ordered fallback).
  EMBEDDINGS_ENABLED: boolFromString(true),
  EMBEDDING_MODEL: z.string().default('gemini-embedding-2'),
  EMBEDDING_FALLBACK_MODELS: z.string().default('gemini-embedding-001'),
  EMBEDDING_DIM: intFromString(3072),
  EMBEDDING_BASE_URL: optStr,
  EMBEDDING_API_KEY: optStr,
  RAG_GROUP_TOPK: intFromString(6),
  RAG_KNOWLEDGE_TOPK: intFromString(2),
  RAG_NEWS_TOPK: intFromString(3),
  RAG_MIN_SCORE: floatFromString(0.3),

  // Short-lived working memory for live conversation ownership/threads. This is not durable lore:
  // it prevents "whose car/topic/opinion is this?" mistakes without bloating prompts.
  THREAD_STATE_ENABLED: boolFromString(true),
  THREAD_STATE_TTL_DAYS: intFromString(5),
  THREAD_STATE_MAX_ACTIVE: intFromString(10),

  // Per-user "heat": verbal-hostility escalation that rises when a user pushes the bot and
  // cools over time / when the user de-escalates. Scored 0..100.
  HEAT_ENABLED: boolFromString(true),
  HEAT_BASELINE: intFromString(12),
  HEAT_MAX: intFromString(100),
  HEAT_DECAY_PER_MINUTE: intFromString(1),

  // Knowledge base (nerd/anime/manga/IT/TV culture) recalled on-demand (RAG), capped so it never
  // bloats the prompt nor makes the character monothematic.
  KNOWLEDGE_ENABLED: boolFromString(true),
  KNOWLEDGE_MAX_ITEMS: intFromString(2),
  KNOWLEDGE_SEED_ON_BOOT: boolFromString(true),

  // Image sending: fetch a waifu/anime image online (SearXNG images), vision-verify it, then send
  // with an on-theme comment. Requires the SearXNG backend + a vision model.
  IMAGE_SEND_ENABLED: boolFromString(true),
  IMAGE_SEND_PROBABILITY: floatFromString(0.15), // chance to attach an image on anime/waifu replies
  IMAGE_QUERY_POOL: z.string().optional(), // comma-separated query seeds (defaults provided)
  // Generated images are inspected by the configured vision model. A clearly wrong result receives
  // one focused retry, normally on the other free backend, before the best candidate is returned.
  IMAGE_GENERATION_QA_ENABLED: boolFromString(true),
  IMAGE_GENERATION_QA_MIN_SCORE: floatFromString(0.72),
  IMAGE_GENERATION_QA_MAX_RETRIES: intFromString(1),

  // Stable Diffusion / Automatic1111 image generation. The endpoint returns base64 bitmap data.
  SD_ENABLED: boolFromString(true),
  SD_API_URL: z.string().default('http://192.168.178.87:7860'),
  SD_MODEL: optStr, // legacy override for the default realistic checkpoint
  // Keep one checkpoint loaded on the shared Forge host. Switching SDXL/SD 1.5 checkpoints was
  // exhausting host RAM on this deployment, so PonyXL is the common generation checkpoint.
  SD_ANIME_MODEL: z.string().default('ponyDiffusionV6XL_v6StartWithThisOne.safetensors'),
  SD_REALISTIC_MODEL: z.string().default('ponyDiffusionV6XL_v6StartWithThisOne.safetensors'),
  SD_NSFW_MODEL: z.string().default('ponyDiffusionV6XL_v6StartWithThisOne.safetensors'),
  SD_NEGATIVE_PROMPT: z
    .string()
    .default(
      'lowres, blurry, bad anatomy, extra fingers, watermark, text, logo, signature, child, loli, shota',
    ),
  SD_STEPS: intFromString(24),
  SD_WIDTH: intFromString(768),
  SD_HEIGHT: intFromString(768),
  SD_CFG_SCALE: floatFromString(6.5),
  // A checkpoint change on a shared Forge host can take longer than the actual sampling run.
  // Keep this generous so the bot waits for the server instead of falsely reporting it offline.
  SD_TIMEOUT_MS: intFromString(300_000),
  SD_QUEUE_TIMEOUT_MS: intFromString(300_000),
  SD_QUEUE_POLL_MS: intFromString(2_000),
  SD_CONTROLNET_ENABLED: boolFromString(true),
  SD_CONTROLNET_OPENPOSE_MODEL: z.string().default('OpenPoseXL2'),
  SD_CONTROLNET_WEIGHT: floatFromString(0.85),
  SD_CONTROLNET_PROCESSOR_RESOLUTION: intFromString(512),
  SD_EXTRA_MODELS: optStr,

  // ---- Image Generation Backend Selection ----
  IMAGE_BACKEND: z.enum(['comfyui', 'stablediffusion']).default('comfyui'),

  // ---- ComfyUI (Qwen-Image-2.1 on Windows host) ----
  COMFYUI_ENABLED: boolFromString(true),
  COMFYUI_API_URL: z.string().default('http://192.168.178.87:8188'),
  COMFYUI_DIFFUSION_MODEL: z.string().default('qwen_image_2.1_int8_convrot.safetensors'),
  COMFYUI_TEXT_ENCODER: z.string().default('qwen3vl_8b_int8_convrot.safetensors'),
  COMFYUI_VAE: z.string().default('qwen_image_2.1_vae_bf16.safetensors'),
  COMFYUI_STEPS: intFromString(25),
  COMFYUI_CFG: floatFromString(1.0),
  COMFYUI_SAMPLER: z.string().default('euler'),
  COMFYUI_SCHEDULER: z.string().default('simple'),
  COMFYUI_TIMEOUT_MS: intFromString(300_000),

  // ---- Agnes AI (remote image + video generation, through the router's OpenAI-compatible API) ----
  // Image: POST /v1/images/generations, used as the PRIMARY generator with local Stable Diffusion
  // as automatic fallback. Video: POST /v1/videos, blocking (~1-2 min) and limited to 1 request per
  // minute upstream. Base URL / key default to the main LLM route (same router, same app key).
  AGNES_BASE_URL: z.string().optional(),
  AGNES_API_KEY: z.string().optional(),
  AGNES_IMAGE_ENABLED: boolFromString(true),
  AGNES_IMAGE_MODEL: z.string().min(1).default('agnes-image-2.1-flash'),
  AGNES_IMAGE_TIMEOUT_MS: intFromString(120_000),
  AGNES_IMAGE_MAX_MB: intFromString(25),
  AGNES_VIDEO_ENABLED: boolFromString(true),
  AGNES_VIDEO_MODEL: z.string().min(1).default('agnes-video-v2.0'),
  AGNES_VIDEO_TIMEOUT_MS: intFromString(300_000),
  // Upstream allows one video per minute; this gates callers before the slot is spent.
  AGNES_VIDEO_MIN_INTERVAL_MS: intFromString(60_000),
  AGNES_VIDEO_MAX_MB: intFromString(45),

  // Autonomous posting: every interval, with a probability, drop an unprompted line (a styled take
  // on a current event from RSS, or a commented waifu image). Also triggerable via /news (/nuovo).
  AUTOPOST_ENABLED: boolFromString(true),
  AUTOPOST_DEFAULT_ENABLED: boolFromString(false), // per-chat default (opt-in, avoids spam)
  AUTOPOST_INTERVAL_MINUTES: intFromString(10),
  AUTOPOST_PROBABILITY: floatFromString(0.05),
  AUTOPOST_IMAGE_RATIO: floatFromString(0.4), // share of autoposts that are a waifu image vs news
  GENERATED_IMAGE_AUTOPOST_ENABLED: boolFromString(false), // keep off until generation quality is approved
  GENERATED_IMAGE_AUTOPOST_INTERVAL_MINUTES: intFromString(10),
  GENERATED_IMAGE_AUTOPOST_PROBABILITY: floatFromString(0.05),
  RSS_FEEDS: z.string().optional(), // comma-separated feed URLs (defaults provided)
  NEWS_MAX_AGE_HOURS: intFromString(12), // only surface items published within this many hours

  // Web/image grounding (free: self-hosted SearXNG + vision-model reverse-image lookup)
  // WEB_SEARCH: ground recency/factual questions with fresh web results.
  WEB_SEARCH_ENABLED: boolFromString(false),
  SEARXNG_URL: z.string().optional(),
  WEB_SEARCH_MAX_RESULTS: intFromString(5),
  WEB_SEARCH_TIMEOUT_MS: intFromString(8000),
  // IMAGE_LOOKUP: answer "who/what is this image / where to buy" by identifying the subject with
  // the vision model and searching it on SearXNG (needs WEB_SEARCH backend too). Lens-equivalent.
  IMAGE_LOOKUP_ENABLED: boolFromString(false),

  // ---- Anime release knowledge (AniList catalog + per-chat follows) ----
  // Structured release metadata only: titles, status, episode counts, airing schedule. No media.
  ANIME_KNOWLEDGE_ENABLED: boolFromString(true),
  /** AniList public GraphQL endpoint. Overridable so a mirror/proxy can be used. */
  ANILIST_API_URL: z
    .string()
    .optional()
    .transform((v) =>
      v && v.trim() ? v.trim().replace(/\/+$/, '') : 'https://graphql.anilist.co',
    ),
  /** Jikan (unofficial MyAnimeList API) used only as secondary enrichment; failures are ignored. */
  ANIME_ENRICHMENT_ENABLED: boolFromString(true),
  JIKAN_API_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim().replace(/\/+$/, '') : 'https://api.jikan.moe/v4')),
  ANIME_KNOWLEDGE_TIMEOUT_MS: intFromString(10_000),
  /** Hard ceiling on a single catalog HTTP response body. */
  ANIME_KNOWLEDGE_MAX_RESPONSE_BYTES: intFromString(512 * 1024),
  /** A cached series older than this is refreshed before being used to answer. */
  ANIME_KNOWLEDGE_REFRESH_MINUTES: intFromString(180),
  /** Ambiguous-title answers never list more than this many candidates. */
  ANIME_KNOWLEDGE_MAX_CANDIDATES: intFromString(5),
  /** SearXNG is only consulted when AniList itself could not resolve the title. */
  ANIME_KNOWLEDGE_SEARCH_FALLBACK: boolFromString(true),
  // Follows / release notifications
  ANIME_FOLLOWS_ENABLED: boolFromString(true),
  ANIME_FOLLOW_POLL_MINUTES: intFromString(30),
  ANIME_MAX_FOLLOWS_PER_CHAT: intFromString(50),
  /** Series polled per tick; keeps the public API usage well inside its rate limit. */
  ANIME_FOLLOW_BATCH_SIZE: intFromString(20),

  // ---- Anime episode acquisition (AnimeUnity + HentaiSaturn) ----
  // Deliberately independent from LINK_MEDIA_*: episodes are long-form, while ordinary pasted
  // clips keep their existing short duration and download budgets.
  ANIME_ARCHIVE_ENABLED: boolFromString(true),
  /** Whole-series jobs are separately switchable and still require an admin at confirmation. */
  ANIME_ARCHIVE_BULK_ENABLED: boolFromString(true),
  ANIME_ARCHIVE_MAX_DURATION_SECONDS: intFromString(10_800),
  ANIME_ARCHIVE_MAX_DOWNLOAD_MB: intFromString(2_048),
  /** Per-file Telegram ceiling for archive uploads. Keep 45 on cloud Bot API; local Bot API can use up to 2000 MB. */
  ANIME_ARCHIVE_MAX_UPLOAD_MB: intFromString(45),
  /** Kept explicit for deployment visibility; the worker enforces sequential execution. */
  ANIME_ARCHIVE_BULK_CONCURRENCY: intFromString(1),
  ANIME_ARCHIVE_TIMEOUT_MS: intFromString(1_800_000),
  ANIME_ARCHIVE_OFFER_TTL_MINUTES: intFromString(15),
  ANIME_ARCHIVE_MAX_RETRIES: intFromString(3),
  ANIME_ARCHIVE_TMP_DIR: z.string().default('.tmp-anime-archive'),

  // ---- Ambient recall (what the bot happens to know about the current topic) ----
  // Runs on every turn, classifies the message into topic domains deterministically and injects a
  // short factual block. Local-first: the reply path does not wait on the network.
  AMBIENT_RECALL_ENABLED: boolFromString(true),
  /** Minimum lexicon evidence before a domain counts as detected. */
  AMBIENT_MIN_DOMAIN_SCORE: floatFromString(1),
  /** Domains considered per message; more than a couple turns recall into a research report. */
  AMBIENT_MAX_DOMAINS: intFromString(2),
  AMBIENT_MAX_FACTS: intFromString(3),
  AMBIENT_MAX_FACTS_PER_PROVIDER: intFromString(2),
  /** Allow at most one network-backed ambient lookup per chat per cooldown window. */
  AMBIENT_ALLOW_NETWORK: boolFromString(true),
  AMBIENT_NETWORK_COOLDOWN_SECONDS: intFromString(90),
  // Wikipedia provider (reference knowledge for the stable domains; no API key)
  AMBIENT_WIKIPEDIA_ENABLED: boolFromString(true),
  AMBIENT_WIKIPEDIA_LANGUAGE: z
    .string()
    .optional()
    .transform((v) => (v && /^[a-z]{2,3}$/i.test(v.trim()) ? v.trim().toLowerCase() : 'it')),
  AMBIENT_WIKIPEDIA_TIMEOUT_MS: intFromString(6_000),
  AMBIENT_WIKIPEDIA_MAX_RESPONSE_BYTES: intFromString(256 * 1024),
  /** Reference knowledge barely moves, so a long cache is both safe and courteous. */
  AMBIENT_CACHE_TTL_HOURS: intFromString(720),
  /**
   * Confidence the passive autoengage gate gives back when the message is about a domain the bot
   * actually holds facts for. Lowers the bar to speak up; never bypasses cooldowns or caps.
   */
  AMBIENT_AUTOENGAGE_BONUS: floatFromString(0.03),
  /**
   * Hard ceiling on the whole ambient recall step. A reply is never worth stalling: whatever has
   * not been recalled by then is simply not recalled this turn.
   */
  AMBIENT_DEADLINE_MS: intFromString(2_500),

  // ---- Social standing and factual stance ----
  // Tracks how each person has treated the bot (warmth earned over months, separate from the
  // fast-decaying heat score) and lets it plant a flag on a disputed fact when it holds a source.
  SOCIAL_STANDING_ENABLED: boolFromString(true),
  // Human-like follow-up questions. Clarifications are deterministic-stateful; curiosity is
  // deliberately sparse so the bot learns without interrogating the room.
  SOCIAL_QUESTIONS_ENABLED: boolFromString(true),
  SOCIAL_QUESTION_CURIOSITY_PROBABILITY: floatFromString(0.1),
  SOCIAL_QUESTION_USER_COOLDOWN_MINUTES: intFromString(720),
  SOCIAL_QUESTION_TTL_MINUTES: intFromString(30),
  SOCIAL_QUESTION_UNQUOTED_ANSWER_WINDOW_MINUTES: intFromString(8),
  /** Take a side in a disagreement only when a source is actually in hand. */
  FACTUAL_STANCE_ENABLED: boolFromString(true),

  // NSFW model routing (hybrid: mode flag > per-chat nsfw mode > lexicon > default model)
  LLM_NSFW_MODEL: z.string().optional(),
  // Optional separate endpoint for the NSFW model (e.g. amoral-gemma on a router) so adult turns
  // can run on a different backend than the primary chat. Empty => reuse LLM_BASE_URL/LLM_API_KEY.
  LLM_NSFW_BASE_URL: z.string().optional(),
  LLM_NSFW_API_KEY: z.string().optional(),
  // initial per-chat NSFW mode: off (never) | base (whole chat uses NSFW model) | smart (per-message lexicon)
  // default 'smart' => new chats use the fast default model for ordinary turns and switch to the
  // NSFW model only on explicit lexicon hits or refusal backstop. With no LLM_NSFW_MODEL set this
  // is inert (the router falls back to the default text model).
  LLM_NSFW_DEFAULT_MODE: z.enum(['off', 'base', 'smart']).default('smart'),
  // optional extra comma-separated NSFW trigger terms appended to the built-in lexicon
  LLM_NSFW_LEXICON: z.string().optional(),
  // buffered refusal backstop: if the default model refuses, silently retry with the NSFW model
  LLM_REFUSAL_FALLBACK: boolFromString(true),
  LLM_REFUSAL_BUFFER_CHARS: intFromString(160),

  // DeepSeek-specific (used when LLM_PROVIDER=deepseek)
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().default('https://api.deepseek.com'),
  DEEPSEEK_MODEL: z.string().optional(),

  // Behaviour defaults (per-chat toggles seed values)
  DEFAULT_LANGUAGE: z.string().default('italian'),
  AUTOENGAGE_DEFAULT_ENABLED: boolFromString(false),
  CONVERSATION_TRACKER_DEFAULT_ENABLED: boolFromString(true),

  // Autoengage limits / cooldowns
  // Emergency ceiling. The persistent group plan applies the effective lower cap.
  MAX_REPLIES_PER_CHAT_PER_HOUR: intFromString(72),
  AUTOENGAGE_MIN_COOLDOWN_SECONDS: intFromString(45),
  AUTOENGAGE_USER_COOLDOWN_SECONDS: intFromString(20),
  // A small direct model keeps the passive gate from adding a full reply-model round trip.
  AUTOENGAGE_MODEL: optStr,
  AUTOENGAGE_MAX_TOKENS: intFromString(160),
  AUTOENGAGE_MIN_CONFIDENCE: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return 0.78;
      const n = Number.parseFloat(v);
      return Number.isNaN(n) ? 0.78 : n;
    }),

  // Conversation memory / retention
  MESSAGE_HISTORY_RETENTION_DAYS: intFromString(30),
  MAX_CONTEXT_MESSAGES: intFromString(25),
  MAX_STORED_MESSAGES_PER_CHAT: intFromString(500),

  // Generic document understanding. Telegram's hosted Bot API allows downloads up to 20 MB;
  // content is extracted as inert text and clipped before it enters an LLM prompt.
  DOCUMENTS_ENABLED: boolFromString(true),
  DOCUMENT_MAX_CHARS_PER_FILE: intFromString(50_000),
  DOCUMENT_MAX_FILES_PER_TURN: intFromString(3),
  DOCUMENT_OCR_ENABLED: boolFromString(false),
  DOCUMENT_TESSERACT_COMMAND: z.string().default('/usr/bin/tesseract'),
  DOCUMENT_PDFTOPPM_COMMAND: z.string().default('/usr/bin/pdftoppm'),
  DOCUMENT_OCR_LANGUAGE: z.string().default('eng'),
  COMPANION_RENDER_ENABLED: boolFromString(false),
  COMPANION_CHROMIUM_COMMAND: z.string().default('/usr/bin/chromium'),
  COMPANION_SANDBOX_COMMAND: z.string().default('/usr/bin/bwrap'),

  // Capability Forge: persists safe, declarative research recipes learned from capability gaps.
  // It never loads or executes generated source code inside the bot process.
  COMPANION_TASKS_ENABLED: boolFromString(true),
  COMPANION_ARTIFACTS_PATH: z.string().default('data/companion-artifacts'),
  COMPANION_TASK_CONCURRENCY: intFromString(2).refine((n) => n >= 1 && n <= 4),
  CAPABILITY_FORGE_ENABLED: boolFromString(true),
  CAPABILITY_STORE_PATH: z.string().default('data/capabilities'),
  CAPABILITY_AUTO_INSTALL_RESEARCH: boolFromString(true),

  // Reviewed local development jobs. Generated source is confined to a detached worktree and
  // never becomes live code without a second, hash-bound admin action in a private chat.
  CAPABILITY_LOCAL_DEVELOPMENT_ENABLED: boolFromString(false),
  CAPABILITY_LOCAL_DEVELOPMENT_STORE_PATH: z.string().default('../.goonerbot-learn'),
  CAPABILITY_LOCAL_DEVELOPMENT_ADMIN_IDS: strictCsvTelegramIds,
  CAPABILITY_LOCAL_DEVELOPMENT_PLANNER_MODEL: z.string().default('gemini-3.6-flash'),
  CAPABILITY_LOCAL_DEVELOPMENT_CODER_MODEL: z.string().default('qwen/qwen3.5-397b-a17b'),
  CAPABILITY_LOCAL_DEVELOPMENT_REVIEW_MODEL: z
    .string()
    .default('nvidia/nemotron-3-super-120b-a12b'),
  CAPABILITY_LOCAL_DEVELOPMENT_MAX_ATTEMPTS: intFromString(2).refine(
    (value) => Number.isInteger(value) && value >= 1 && value <= 3,
    'CAPABILITY_LOCAL_DEVELOPMENT_MAX_ATTEMPTS must be between 1 and 3',
  ),
  CAPABILITY_LOCAL_DEVELOPMENT_JOB_TIMEOUT_MS: intFromString(20 * 60_000).refine(
    (value) => Number.isInteger(value) && value >= 60_000 && value <= 60 * 60_000,
    'CAPABILITY_LOCAL_DEVELOPMENT_JOB_TIMEOUT_MS must be between 60000 and 3600000',
  ),

  // Usage limits (points). Large default => effectively unlimited unless configured.
  DEFAULT_USAGE_LIMIT: intFromString(1_000_000_000),

  // Default ban duration in seconds when /ban is used without an explicit duration.
  // 0 => permanent.
  DEFAULT_BAN_SECONDS: intFromString(0),

  // Telegram streaming UX
  ENABLE_MESSAGE_STREAMING: boolFromString(true),
  STREAM_EDIT_INTERVAL_MS: intFromString(1200),

  // Anti-spam: minimum seconds between accepted command invocations per user.
  COMMAND_RATE_LIMIT_SECONDS: intFromString(1),

  // ---- Brain: per-stage model overrides (empty => fall back to LLM_MODEL) ----
  SCENE_MODEL: optStr,
  REALISTIC_EVALUATOR_ENABLED: boolFromString(true),
  REALISTIC_EVALUATOR_MODEL: optStr,
  REALISTIC_EVALUATOR_TEMPERATURE: floatFromString(0.1),
  CORTEX_LLM_ENABLED: boolFromString(true),
  CORTEX_MODEL: optStr,
  CORTEX_TEMPERATURE: floatFromString(0.1),
  CORTEX_MAX_TOKENS: intFromString(1200),
  PLANNER_MODEL: optStr,
  REPLY_MODEL: optStr,
  RANKER_MODEL: optStr,

  // Brain temperatures
  SCENE_TEMPERATURE: floatFromString(0.2),
  PLANNER_TEMPERATURE: floatFromString(0.3),
  REPLY_TEMPERATURE: floatFromString(0.95),
  RANKER_TEMPERATURE: floatFromString(0.1),
  MEMORY_TEMPERATURE: floatFromString(0.1),

  // Reply generation. One primary candidate is enough after the deterministic planner/ranker
  // hardening; parallel copies of the same 15-25k prompt only amplify upstream quota/outage bursts.
  REPLY_CANDIDATE_COUNT: intFromString(1),
  // Last-mile rescue only: used once when every primary reply candidate failed before producing text.
  // This is intentionally separate from the global LLM fallback chain so Cortex/Scene are not retried.
  REPLY_RESCUE_MODEL: optStr,
  REPLY_MAX_REGENERATIONS: intFromString(1),
  REPLY_TOP_P: floatFromString(0.95),
  REPLY_FREQUENCY_PENALTY: floatFromString(0.6),
  REPLY_PRESENCE_PENALTY: floatFromString(0.4),
  MAX_REPLY_CHARS: intFromString(420),
  MAX_REPLY_LINES: intFromString(3),

  // Memory engine
  MEMORY_MIN_CONFIDENCE: floatFromString(0.68),
  MEMORY_AUTO_MIN_CONFIDENCE: floatFromString(0.75),
  MEMORY_MIN_SALIENCE: floatFromString(0.45),
  MEMORY_MAX_CANDIDATES_PER_RUN: intFromString(8),
  MEMORY_MAX_ITEMS_PER_REPLY: intFromString(3),
  MEMORY_MAX_EXPLICIT_CALLBACKS_PER_REPLY: intFromString(1),
  MEMORY_ITEM_COOLDOWN_MINUTES: intFromString(360),
  MEMORY_SUBJECT_COOLDOWN_MINUTES: intFromString(120),

  // Jobs
  MEMORY_MINING_ENABLED: boolFromString(true),
  LEGACY_MAINTENANCE_ENABLED: boolFromString(true),
  /** Maximum new human messages processed by one extraction call. */
  MEMORY_MINING_BATCH_MESSAGES: intFromString(20),
  /** Total bounded chat window, including look-behind context around each new batch. */
  MEMORY_MINING_CONTEXT_MESSAGES: intFromString(30),
  /** UTF-8 prompt bytes for transcript/context before fixed instructions and known-memory context. */
  MEMORY_MINING_MAX_WINDOW_BYTES: intFromString(12_000).refine(
    (value) => Number.isInteger(value) && value >= 1_024,
    'MEMORY_MINING_MAX_WINDOW_BYTES must be an integer >= 1024',
  ),
  MEMORY_MINING_INTERVAL_SECONDS: intFromString(60),
  FEEDBACK_LEARNING_ENABLED: boolFromString(true),
  FEEDBACK_LOOKAHEAD_MESSAGES: intFromString(10),
  BRAIN_DEBUG_TTL_DAYS: intFromString(7),
  BOT_REPLIES_RETENTION_DAYS: intFromString(30),

  // Debug
  BRAIN_DEBUG_ENABLED: boolFromString(true),
  DEBUG_COMMANDS_ADMIN_ONLY: boolFromString(true),

  // Repetition guard
  REPETITION_SIMILARITY_THRESHOLD: floatFromString(0.72),

  // ---- Voice: TTS (Kokoro / OpenAI-compatible) ----
  TTS_ENABLED: boolFromString(false),
  TTS_BASE_URL: optStr, // e.g. http://192.168.178.87:8880
  TTS_MODEL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'tts-1')),
  TTS_VOICE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'im_nicola')),
  TTS_API_KEY: optStr,
  TTS_FORMAT: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'wav')),
  TTS_SPEED: floatFromString(1),
  // Explicit readings use multiple requests. Only spontaneous voice replies have a text limit.
  TTS_MAX_CHARS: intFromString(600).refine((value) => value > 0),
  TTS_TIMEOUT_MS: intFromString(30000),
  TTS_TAIL_PADDING_MS: intFromString(600),
  // Probability of voicing a normal reply on its own (0..1). Voice replies to incoming voice are separate.
  TTS_AUTO_VOICE_PROBABILITY: floatFromString(0.12),
  // Always reply with voice when the user sent a voice message.
  TTS_REPLY_TO_VOICE: boolFromString(true),

  // ---- Voice: STT (local) ----
  STT_ENABLED: boolFromString(false),
  STT_ENGINE: z.enum(['auto', 'tinyasr', 'whisper']).default('auto'),
  TINYASR_DIR: z.string().trim().min(1).default('vendor/tinyasr'),
  WHISPER_BIN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'vendor/whisper.cpp/build/bin/whisper-cli')),
  WHISPER_MODEL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'vendor/models/ggml-base.bin')),
  FFMPEG_BIN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'vendor/bin/ffmpeg')),
  STT_LANGUAGE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'auto')),
  STT_THREADS: intFromString(4),
  STT_TIMEOUT_MS: intFromString(60000),
  // Deprecated compatibility option. Voice processing requires explicit addressing.
  STT_TRANSCRIBE_ALL: boolFromString(false),

  // Music: /sing /play (and natural language: "mi canti X", "suona X", "play X", "cántame X").
  // Searches YouTube via yt-dlp, extracts up to MUSIC_MAX_DURATION_SECONDS of audio, converts to
  // OGG/Opus and sends it as a voice note. Needs the yt-dlp binary + ffmpeg.
  MUSIC_ENABLED: boolFromString(true),
  YTDLP_BIN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : 'vendor/bin/yt-dlp')),
  MUSIC_MAX_DURATION_SECONDS: intFromString(720), // 12 minutes
  MUSIC_TIMEOUT_MS: intFromString(240000), // search + download + transcode budget
  MUSIC_PROXY: z.string().optional(), // optional outbound proxy for yt-dlp

  // ---- Link media rehost: download media from URLs posted in chat and re-upload as Telegram
  // attachments. Native extractors retain social context; yt-dlp handles video sites and embeds.
  LINK_MEDIA_ENABLED: boolFromString(true),
  LINK_MEDIA_AUTO_REHOST: boolFromString(true),
  LINK_MEDIA_AI_COMMENT_ENABLED: boolFromString(true),
  LINK_MEDIA_COMMENT_ONLY_WHEN_ADDRESSED: boolFromString(false),
  LINK_MEDIA_MAX_URLS_PER_MESSAGE: intFromString(2),
  LINK_MEDIA_MAX_MEDIA_PER_URL: intFromString(6),
  LINK_MEDIA_MAX_DOWNLOAD_MB: intFromString(150),
  LINK_MEDIA_MAX_UPLOAD_MB: intFromString(100),
  LINK_MEDIA_MAX_DURATION_SECONDS: intFromString(900),
  LINK_MEDIA_AI_MAX_DURATION_SECONDS: intFromString(90),
  LINK_MEDIA_TIMEOUT_MS: intFromString(240000),
  LINK_MEDIA_CHAT_COOLDOWN_SECONDS: intFromString(8),
  LINK_MEDIA_USER_COOLDOWN_SECONDS: intFromString(20),
  LINK_MEDIA_TMP_DIR: z.string().default('.tmp-link-media'),
  LINK_MEDIA_ALLOWED_HOSTS: z.string().optional(),
  LINK_MEDIA_BLOCKED_HOSTS: z.string().optional(),
  LINK_MEDIA_NSFW_ALLOW: boolFromString(false),
  // Prefer a Netscape jar exported from a dedicated browser profile. Site-specific values override
  // the shared jar and may also be raw Cookie headers for backwards compatibility.
  LINK_MEDIA_COOKIES_FILE: optStr,
  LINK_MEDIA_COOKIES_INSTAGRAM: optStr,
  LINK_MEDIA_COOKIES_TIKTOK: optStr,
  LINK_MEDIA_COOKIES_FACEBOOK: optStr,
  LINK_MEDIA_COOKIES_X: optStr,
  LINK_MEDIA_COOKIES_YOUTUBE: optStr,
  // Extra trusted domains to route through yt-dlp. This extends the built-in social/video registry.
  LINK_MEDIA_EXTRA_YTDLP_HOSTS: z.string().optional(),
  // Optional browser impersonation fallback (for example "chrome"). Leave empty normally: forcing
  // it globally can reduce stability, while supported extractors request it when they need it.
  LINK_MEDIA_YTDLP_IMPERSONATE: optStr,
  // Deno is yt-dlp's preferred JS runtime; the resolver falls back to the running Node executable.
  LINK_MEDIA_YTDLP_JS_RUNTIME: optStr,
  // Default-on network namespace. Without it yt-dlp/ffmpeg redirects cannot share the native HTTP
  // client's DNS-rebinding/SSRF guard. Disable only behind an independently filtered egress proxy.
  LINK_MEDIA_YTDLP_NETWORK_ISOLATION: boolFromString(true),
  LINK_MEDIA_BWRAP_BIN: z.string().default('/usr/bin/bwrap'),
  LINK_MEDIA_PROXY: z.string().optional(),
  LINK_MEDIA_CACHE_TTL_DAYS: intFromString(30),

  // Gooneuro Email Client (IMAP inbox polling + SMTP outbound + mandatory Telegram audit copy)
  EMAIL_ENABLED: boolFromString(false),
  EMAIL_OWNER_TELEGRAM_ID: z.preprocess(
    (v) => (v === '' || v == null ? undefined : Number(v)),
    z.number().int().positive().safe().optional(),
  ),
  EMAIL_ADDRESS: optStr,
  EMAIL_DISPLAY_NAME: z.string().default('Gooneuro'),
  EMAIL_IMAP_HOST: optStr,
  EMAIL_IMAP_PORT: intFromString(993),
  EMAIL_IMAP_SECURE: boolFromString(true),
  EMAIL_IMAP_USER: optStr,
  EMAIL_IMAP_PASS: optStr,
  EMAIL_SMTP_HOST: optStr,
  EMAIL_SMTP_PORT: intFromString(465),
  EMAIL_SMTP_SECURE: boolFromString(true),
  EMAIL_SMTP_USER: optStr,
  EMAIL_SMTP_PASS: optStr,
  EMAIL_POLL_INTERVAL_SECONDS: intFromString(120),
  EMAIL_AUDIT_HANDLE: optStr,
  EMAIL_AUDIT_CHAT_ID: z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? undefined : Number(v)),
    z.number().int().optional(),
  ),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

/**
 * Parse and validate process.env. Fails fast (throws) on invalid required config.
 * Optional capabilities (vision/image/transcription models, provider keys) never fail here.
 */
export function loadEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.TELEGRAM_INGRESS_QUEUE_MAX < parsed.data.TELEGRAM_INGRESS_CONCURRENCY) {
    throw new Error(
      'Invalid environment configuration:\n  - TELEGRAM_INGRESS_QUEUE_MAX: must be >= TELEGRAM_INGRESS_CONCURRENCY',
    );
  }
  return parsed.data;
}

export function getEnv(): Env {
  if (!cached) cached = loadEnv();
  return cached;
}

/** Test helper to reset the cached env. */
export function resetEnvCache(): void {
  cached = null;
}
