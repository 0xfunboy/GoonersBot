import type { ReplyContext, ReplyOutcome } from './reply.js';
import type { AppConfig } from '../config/index.js';
import type { Localizer } from '../config/i18n.js';
import type { ReplyPlanner } from '../brain/replyPlanner.js';
import type { StyleEngine } from '../brain/styleEngine.js';
import type { CortexTool, SourcedCortexDecision } from '../brain/cortex/schema.js';
import type { ReplyPlan, RoastBudget, TurnEvaluation } from '../brain/types.js';
import type { RetrievedMemory } from '../memory/types.js';
import type { StoredMessage } from '../storage/repositories/messages.js';
import { authoredText } from '../utils/authoredText.js';

export interface ImmediateReplyInput extends Pick<
  ReplyOutcome,
  'visionCalls' | 'transcriptionCalls' | 'scene' | 'evaluation' | 'understanding'
> {
  transcribed: ReplyOutcome['transcribedUserMessage'];
  threadState: NonNullable<ReplyOutcome['threadState']>;
  history: StoredMessage[];
  recentNegativeFeedback: boolean;
  cortexDecision?: SourcedCortexDecision;
}

interface ReplyServices {
  config: AppConfig;
  planner: ReplyPlanner;
  styleEngine: StyleEngine;
  localizer: Localizer;
}
export type ImmediateReplyParams = Pick<ReplyOutcome, 'styleVariant'> &
  Partial<
    Pick<
      ReplyOutcome,
      | 'newsDelivery'
      | 'text'
      | 'companionTaskId'
      | 'generatedArtifacts'
      | 'providerBundle'
      | 'imageBuffer'
      | 'imageSpoiler'
      | 'imagePrompt'
      | 'imageProfile'
      | 'imageAspectRatio'
      | 'videoBuffer'
      | 'videoSpoiler'
      | 'videoMeta'
      | 'linkMediaUrl'
      | 'animeArchiveResult'
      | 'audioBuffer'
      | 'music'
      | 'imageCalls'
      | 'visionCalls'
      | 'usage'
      | 'model'
      | 'plan'
    >
  >;

function recentHumanMessageLengths(history: StoredMessage[]): number[] {
  return history
    .filter((message) => !message.isBot)
    .slice(-8)
    .map((message) => authoredText(message.message.messageText).replace(/\s+/g, ' ').length)
    .filter((length) => length > 0);
}

/** Keep the exact host result even if the second part of a mixed request failed. */
export function withControlReceipt(receipt: string | null | undefined, text: string): string {
  if (!receipt || text === receipt || text.startsWith(receipt + '\n')) return text;
  return text ? receipt + '\n\n' + text : receipt;
}

/** One instance per turn. The control receipt and social ceiling arrive during dispatch. */
export class ImmediateReplies {
  controlReply: string | null | undefined;
  roastCeiling: RoastBudget | undefined;
  readonly privateMail: boolean;
  constructor(
    private readonly ctx: ReplyContext,
    private readonly turn: ImmediateReplyInput,
    private readonly services: ReplyServices,
  ) {
    this.privateMail =
      turn.understanding.proposedOperations.some((op) => op.capabilityId === 'email') ||
      this.wants('email', 'email');
  }

  callFor(tool: CortexTool) {
    return this.turn.cortexDecision?.toolCalls.find((call) => call.tool === tool);
  }
  wants(tool: CortexTool, legacy: TurnEvaluation['providerRequests'][number]): boolean {
    return this.turn.cortexDecision
      ? Boolean(this.callFor(tool))
      : this.turn.evaluation.providerRequests.includes(legacy);
  }
  localize(key: string, vars: Record<string, string | number> = {}): string {
    return this.services.localizer.tPlain(key, vars, this.ctx.language) ?? key;
  }
  clarifyTarget(): ReplyOutcome {
    const { ctx } = this;
    return this.outcome({
      text: ctx.language.startsWith('en')
        ? 'Which task do you mean? Reply to the latest receipt for that task.'
        : ctx.language.startsWith('es')
          ? '¿A qué tarea te refieres? Responde al último mensaje de esa tarea.'
          : 'A quale lavoro ti riferisci? Rispondi all’ultimo messaggio di quel lavoro.',
      styleVariant: 'companion:clarification',
    });
  }
  plan(retrievedMemories: RetrievedMemory[] = []): ReplyPlan {
    const { ctx } = this;
    const { scene, evaluation, history, recentNegativeFeedback } = this.turn;
    const bannedOpenings = [
      ...this.services.styleEngine.bannedOpenings(ctx.recentBotReplies),
      ...this.services.styleEngine.recurringTics(ctx.recentBotReplies),
    ];
    const fatiguedConcepts = [
      ...this.services.styleEngine.fatiguedConcepts(ctx.recentBotReplies),
      ...this.services.styleEngine.fatiguedMotifs(ctx.recentBotReplies, ctx.message.messageText),
    ];
    return this.services.planner.plan({
      scene,
      evaluation,
      retrievedMemories,
      bannedOpenings,
      currentHandle: ctx.person.userHandle,
      maxLines: this.services.config.env.MAX_REPLY_LINES,
      maxChars: Math.min(this.services.config.env.MAX_REPLY_CHARS, ctx.topicReplyLimit ?? Infinity),
      recentHumanMessageLengths: recentHumanMessageLengths(history),
      passive: Boolean(ctx.passive),
      recentNegativeFeedback,
      fatiguedConcepts,
      ...(this.roastCeiling ? { standingRoastCeiling: this.roastCeiling } : {}),
    });
  }
  outcome(params: ImmediateReplyParams): ReplyOutcome {
    const { controlReply, privateMail } = this;
    const {
      transcribed,
      visionCalls,
      transcriptionCalls,
      scene,
      evaluation,
      understanding,
      cortexDecision,
      threadState,
    } = this.turn;
    const out: ReplyOutcome = {
      text: withControlReceipt(controlReply, params.text ?? ''),
      ...(privateMail ? { privateMail: true } : {}),
      ...(params.newsDelivery ? { newsDelivery: params.newsDelivery } : {}),
      transcribedUserMessage: transcribed,
      usage: params.usage ?? { inputTokens: 0, outputTokens: 0, estimated: true },
      model: params.model ?? null,
      visionCalls: params.visionCalls ?? visionCalls,
      transcriptionCalls,
      imageCalls: params.imageCalls ?? 0,
      scene,
      plan: params.plan ?? this.plan(),
      styleVariant: params.styleVariant,
      retrieved: [],
      usedMemoryIds: [],
      candidates: [],
      ranked: [],
      repetitionChecks: [],
      evaluation,
      understanding,
      ...(cortexDecision ? { cortex: cortexDecision } : {}),
      providerBundle: {
        ...(threadState.promptBlock ? { threadContext: threadState.promptBlock } : {}),
        ...(params.providerBundle ?? { sources: [] }),
      },
      threadState,
    };
    if (params.imageBuffer) out.imageBuffer = params.imageBuffer;
    if (params.imageSpoiler) out.imageSpoiler = true;
    if (params.imagePrompt) out.imagePrompt = params.imagePrompt;
    if (params.imageProfile) out.imageProfile = params.imageProfile;
    if (params.imageAspectRatio) out.imageAspectRatio = params.imageAspectRatio;
    if (params.videoBuffer) out.videoBuffer = params.videoBuffer;
    if (params.videoSpoiler) out.videoSpoiler = true;
    if (params.videoMeta) out.videoMeta = params.videoMeta;
    if (params.linkMediaUrl) out.linkMediaUrl = params.linkMediaUrl;
    if (params.animeArchiveResult) out.animeArchiveResult = params.animeArchiveResult;
    if (params.audioBuffer) out.audioBuffer = params.audioBuffer;
    if (params.music) out.music = params.music;
    if (params.companionTaskId) out.companionTaskId = params.companionTaskId;
    if (params.generatedArtifacts) out.generatedArtifacts = params.generatedArtifacts;
    return out;
  }
}
