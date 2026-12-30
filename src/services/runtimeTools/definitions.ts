import type { AppConfig } from '../../config/index.js';
import type { AgentToolDefinition } from '../../agent/index.js';
import {
  runtimeCapabilityManifest,
  validateCapabilityInvocation,
  validateCapabilityOutput,
  type BuiltinCapabilityId,
} from '../../companion/capabilities/catalog.js';
import type { AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';

export function runtimeDefinitions(
  deps: AgentRuntimeDependencies,
  input: AgentRuntimeInput,
): AgentToolDefinition[] {
  const defs: AgentToolDefinition[] = [];
  const add = (
    name: BuiltinCapabilityId,
    options: Pick<AgentToolDefinition, 'maxCalls' | 'timeoutMs' | 'maxArtifactsPerKind'> = {},
  ): void => {
    const manifest = runtimeCapabilityManifest(name);
    defs.push({
      name,
      description: manifest.description,
      risk: manifest.adapterRisk,
      maxCalls: manifest.defaultMaxCalls,
      timeoutMs: manifest.defaultTimeoutMs,
      validateInput: (action) => validateCapabilityInvocation(name, action),
      validateOutput: (action, output) => validateCapabilityOutput(name, action, output),
      ...options,
    });
  };

  if (input.socialContext || input.groupContext) add('group_rag');
  if (deps.knowledge.enabled) add('knowledge_rag');
  if (deps.anime.enabled) add('anime_knowledge', { maxCalls: 2 });
  const cortexRequestedAnimeArchive = Boolean(
    input.requestedActions?.some((action) => action.tool === 'anime_archive'),
  );
  if (deps.animeArchive.enabled && input.allowAnimeArchiveWrite && cortexRequestedAnimeArchive)
    add('anime_archive', { maxCalls: 1, timeoutMs: 20_000 });
  if (deps.grounding.enabled) add('web_search', { maxCalls: 3, timeoutMs: 95_000 });
  if (deps.grounding.pageAuditEnabled) add('page_scan', { maxCalls: 2, timeoutMs: 65_000 });
  if (deps.news?.enabled) add('news', { maxCalls: 2 });
  if (deps.workflows) add('workflow');
  if (deps.companionMemory) add('companion_memory');
  if (deps.integrations?.()) add('connected_service');
  // Private mail is deliberately absent from the model-planned graph.
  if (deps.systemInfo?.hasModelCatalog) add('model_catalog', { maxCalls: 1, timeoutMs: 10_000 });
  if (deps.llm.capabilities.chat || (deps.localDevelopment?.enabled && !input.context.isGroup))
    add('code_work');
  add('data_analysis', { maxCalls: 2, maxArtifactsPerKind: { document: 2 } });
  if (input.visual && deps.grounding.enabled) add('image_lookup');
  if (input.documentContext)
    add('document_read', {
      maxCalls: 1,
      timeoutMs: documentAnalysisTimeout(deps.config),
    });
  if (deps.media.canGenerateImage || deps.video.enabled)
    add('media_prompt', {
      maxCalls: 2,
      timeoutMs: mediaPromptTimeout(deps.config),
    });
  if (deps.media.canGenerateImage)
    add('image_gen', {
      maxCalls: 5,
      timeoutMs: imageGenerationTimeout(deps.config),
      maxArtifactsPerKind: { image: 1 },
    });
  if (deps.video.enabled)
    add('video_gen', {
      maxCalls: 1,
      timeoutMs: videoGenerationTimeout(deps.config),
      maxArtifactsPerKind: { video: 1 },
    });
  if (deps.music.enabled)
    add('music', {
      maxCalls: 1,
      timeoutMs: Math.min(900_000, deps.config.music.timeoutMs + 10_000),
      maxArtifactsPerKind: { audio: 1 },
    });
  if (deps.config.linkMedia.enabled)
    add('link_media', {
      maxCalls: 4,
      maxArtifactsPerKind: { link: 1 },
    });
  if (deps.llm.capabilities.chat)
    add('translate', {
      maxCalls: 2,
      timeoutMs: mediaPromptTimeout(deps.config),
    });
  if (deps.llm.capabilities.chat)
    add('document_create', { maxCalls: 2, maxArtifactsPerKind: { document: 1 } });
  if (input.speechResults?.some((result) => result.status === 'ok')) add('transcribe');
  if (deps.tts.enabled)
    add('tts', {
      maxCalls: 1,
      timeoutMs: Math.min(
        900_000,
        Math.max(240_000, (deps.config.voice?.tts?.timeoutMs ?? 60_000) + 10_000),
      ),
      maxArtifactsPerKind: { audio: 1 },
    });
  if (deps.capabilities.enabled)
    add('capability_forge', {
      maxCalls: 1,
      timeoutMs: capabilityTimeout(deps.config),
    });
  return defs;
}

function mediaPromptTimeout(config: AppConfig): number {
  const routes = Math.max(1, Math.min(5, 2 + (config.llm?.freeFallbacks?.length ?? 0)));
  const requestTimeout = config.llm?.requestTimeoutMs ?? 60_000;
  return Math.min(900_000, Math.max(90_000, requestTimeout * routes * 2 + 10_000));
}

function imageGenerationTimeout(config: AppConfig): number {
  const providerRound =
    config.agnes.image.timeoutMs +
    config.stableDiffusion.queueTimeoutMs +
    config.stableDiffusion.timeoutMs +
    30_000;
  const qaEnabled = config.env?.IMAGE_GENERATION_QA_ENABLED ?? true;
  const qaRetries = qaEnabled
    ? Math.max(0, Math.min(2, config.env?.IMAGE_GENERATION_QA_MAX_RETRIES ?? 1))
    : 0;
  const rounds = 1 + qaRetries;
  const visionBudget = qaEnabled ? (config.llm?.requestTimeoutMs ?? 60_000) * rounds : 0;
  // Budget for the same render→vision→corrective-render loop as MediaProcessor, then apply the
  // coordinator's hard 15-minute deadline. Under simultaneous worst-case provider timeouts the
  // later corrective round is deliberately best-effort rather than holding a Telegram turn open
  // for 20+ minutes.
  return Math.min(900_000, Math.max(180_000, providerRound * rounds + visionBudget));
}

function videoGenerationTimeout(config: AppConfig): number {
  return Math.min(900_000, Math.max(180_000, config.agnes.video.timeoutMs + 90_000));
}

function capabilityTimeout(config: AppConfig): number {
  const llmBudget = mediaPromptTimeout(config);
  const groundingBudget = config.search.timeoutMs * 6;
  return Math.min(900_000, Math.max(180_000, llmBudget + groundingBudget));
}

function documentAnalysisTimeout(config: AppConfig): number {
  const routes = Math.max(1, Math.min(5, 2 + (config.llm?.freeFallbacks?.length ?? 0)));
  const requestTimeout = config.llm?.requestTimeoutMs ?? 60_000;
  // Up to four batches plus a synthesis call; host-capped so a planner cannot shrink it.
  return Math.min(900_000, Math.max(180_000, requestTimeout * routes * 5 + 15_000));
}
