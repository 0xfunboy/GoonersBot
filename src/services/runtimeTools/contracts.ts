import type { AppConfig } from '../../config/index.js';
import type { ChatContext, Person, VideoSendMeta, IncomingMessage } from '../../domain/types.js';
import type { ToolExecutionOutput } from '../../agent/index.js';
import type { LLMProvider } from '../../providers/llm/types.js';
import type { MediaProcessor } from '../../providers/media/index.js';
import type { MusicResult, MusicService } from '../../providers/media/music.js';
import type { AgnesVideoGenerator } from '../../providers/video/agnes.js';
import type { TtsProvider } from '../../providers/voice/tts.js';
import type { ImageProfile } from '../../providers/image/stableDiffusion.js';
import type { GroundingService } from '../../search/groundingService.js';
import type { KnowledgeRetriever } from '../../knowledge/knowledgeRetriever.js';
import type { AnimeKnowledgeService } from '../../anime/knowledgeService.js';
import type {
  AnimeArchivePreparationResult,
  AnimeArchiveService,
} from '../../anime/archive/service.js';
import type { ImageFinder } from '../../media/imageFinder.js';
import type { GroupQuotaService } from '../groupQuota.js';
import type { EmailService } from '../email.js';
import type { SystemInfoService } from '../systemInfo.js';
import type { ImagePromptService, PreparedImagePrompt } from '../imagePrompt.js';
import type { PreparedVideoPrompt, VideoPromptService } from '../videoPrompt.js';
import type { CapabilityForge } from '../../capabilities/forge.js';
import type { CapabilityExecutionStatus } from '../../capabilities/types.js';
import type { BotReplyRecord, ReplyPlan, SocialSignal } from '../../brain/types.js';
import type { AgentPlanningContext } from '../../agent/types.js';
import type { PlannedAction } from '../../agent/schemas.js';
import type { ReminderService } from '../../companion/workflows/index.js';
import type { ContinuationStore } from '../../agent/progress.js';
import type { CompanionMemoryService } from '../../companion/memory/service.js';
import type { IntegrationService } from '../../integrations/service.js';
import type { LocalDevelopmentService } from '../../capabilities/localDevelopmentService.js';
import type { NewsService } from '../../news/newsService.js';
import type { RuntimeCapabilitySnapshotItem } from '../../companion/capabilities/catalog.js';
import type { ObservationBundle } from '../../companion/capabilities/dispatch.js';

export type RuntimeData =
  | { kind: 'text'; text: string }
  | { kind: 'image_prompt'; prepared: PreparedImagePrompt; sourceRequest: string }
  | { kind: 'video_prompt'; prepared: PreparedVideoPrompt; sourceRequest: string }
  | {
      kind: 'image';
      buffer: Buffer;
      spoiler: boolean;
      generationAttempts: number;
      qaVisionCalls: number;
      prompt?: string;
      profile?: ImageProfile;
      aspectRatio?: '16:9' | '9:16' | '1:1';
    }
  | { kind: 'video'; buffer: Buffer; spoiler: boolean; meta: VideoSendMeta }
  | { kind: 'voice'; buffer: Buffer }
  | { kind: 'document'; buffer: Buffer; mime: string; name: string }
  | {
      kind: 'documents';
      documents: Array<{ buffer: Buffer; mime: string; name: string }>;
      analysis?: unknown;
    }
  | { kind: 'music'; result: MusicResult }
  | { kind: 'link_media'; url: string }
  | { kind: 'anime_archive'; result: AnimeArchivePreparationResult }
  | {
      kind: 'capability';
      text: string;
      capabilityId?: string;
      command?: string;
      status: CapabilityExecutionStatus;
      /** True only when this turn published a new manifest, not merely because one exists. */
      installed: boolean;
    };

export interface AgentRuntimeInput {
  speechResults?: IncomingMessage['speechResults'];
  continuation?: ContinuationStore;
  readPresentation?: () => Promise<SocialSignal | undefined>;
  /** Host-owned durable action receipt/checkpoint wrapper; the closure preserves bound context. */
  executeAction?: (
    action: PlannedAction,
    invoke: () => Promise<ToolExecutionOutput>,
    signal?: AbortSignal,
  ) => Promise<ToolExecutionOutput>;
  requestKey?: string;
  requestTime?: string;
  allowWorkflowWrite?: boolean;
  request: string;
  language: string;
  person: Person;
  context: ChatContext;
  model?: string;
  recentMessages: Array<{ handle: string; text: string }>;
  socialContext?: string;
  groupContext?: string;
  documentContext?: string | null;
  /**
   * Verified facts about what is being discussed, recalled before any tool ran.
   *
   * The agent must see these: when the planner picks the wrong tool for a question the catalog
   * could already answer, this is the difference between a grounded reply and a verification
   * failure shown to the user.
   */
  ambientContext?: string;
  /** Trusted intent already selected by Cortex; preserves composite requests if planner JSON fails. */
  requestedActions?: AgentPlanningContext['requestedActions'];
  /** Same readiness view shown to Cortex; definitions remain the executable source of truth. */
  capabilitySnapshot?: readonly RuntimeCapabilitySnapshotItem[];
  /** Deterministic social floor shared with the ordinary conversational pipeline. */
  socialSignal?: SocialSignal;
  /** Concrete reply contract and recent outputs used by the semantic repetition guard. */
  replyPlan?: ReplyPlan;
  recentBotReplies?: BotReplyRecord[];
  visual?: { buffer: Buffer; mime: string } | null;
  quotaBypass?: boolean;
  /** Natural whole-series archive authority already resolved by the host permission layer. */
  animeArchiveAdmin?: boolean;
  /** Approved addressed turns may execute the archive tool's persistent offer/queue writes. */
  allowAnimeArchiveWrite?: boolean;
  allowCapabilityInstall?: boolean;
  nsfwEnabled?: boolean;
  signal?: AbortSignal;
  /** Live image generation progress callback for chat status messages. */
  onImageProgress?: (update: {
    prompt: string;
    percent: number;
    stage?: string;
  }) => void | Promise<void>;
}

export type RuntimeArtifactData = Extract<
  RuntimeData,
  {
    kind: 'image' | 'video' | 'voice' | 'music' | 'link_media' | 'anime_archive' | 'document';
  }
>;

export interface AgentRuntimeResult {
  privateMail?: boolean;
  observations?: ObservationBundle[];
  runtimeArtifacts?: Array<{ actionId: string; data: RuntimeArtifactData }>;
  text: string;
  sources: string[];
  styleVariant: string;
  imageCalls: number;
  visionCalls: number;
  imageBuffer?: Buffer;
  imageSpoiler?: boolean;
  imagePrompt?: string;
  imageProfile?: string;
  imageAspectRatio?: string;
  videoBuffer?: Buffer;
  videoSpoiler?: boolean;
  videoMeta?: VideoSendMeta;
  audioBuffer?: Buffer;
  music?: MusicResult;
  linkMediaUrl?: string;
  animeArchiveResult?: AnimeArchivePreparationResult;
  status: 'complete' | 'partial' | 'failed';
  actionCount: number;
}

export interface AgentRuntimeDependencies {
  config: AppConfig;
  llm: LLMProvider;
  media: MediaProcessor;
  music: MusicService;
  video: AgnesVideoGenerator;
  tts: TtsProvider;
  grounding: GroundingService;
  knowledge: KnowledgeRetriever;
  imageFinder: ImageFinder;
  imagePrompts: ImagePromptService;
  videoPrompts: VideoPromptService;
  quota: GroupQuotaService;
  capabilities: CapabilityForge;
  anime: AnimeKnowledgeService;
  animeArchive: AnimeArchiveService;
  news?: NewsService;
  workflows?: ReminderService;
  companionMemory?: CompanionMemoryService;
  integrations?: () => IntegrationService | undefined;
  localDevelopment?: LocalDevelopmentService;
  email?: EmailService;
  systemInfo?: SystemInfoService;
}
