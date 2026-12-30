import { actorKey } from '../utils/handles.js';
import type { Context } from 'grammy';
import type { ChatContext, IncomingMessage, Person } from '../domain/types.js';
import { currentLlmUsage, currentModelAttempts } from '../providers/llm/requestContext.js';
import { speechUsage } from '../providers/voice/transcript.js';
import type { QuotaDecision } from '../services/groupQuota.js';
import type { Services } from '../services/index.js';
import type { ReplyOutcome } from '../services/reply.js';
import { childLogger } from '../utils/logger.js';
import { localizeResponse, sendResponse } from './render.js';

const log = childLogger('turn-budget');

export function mediaCostFlags(message: IncomingMessage): [boolean, boolean] {
  const sources = [message.currentMediaKind, message.repliedMediaKind];
  return [
    Boolean(
      message.imageBuffer ||
      message.repliedImageBuffer ||
      message.videoBuffer ||
      message.repliedVideoBuffer ||
      message.attachments?.length ||
      sources.some(
        (k) => k && ['photo', 'video', 'video_note', 'document', 'animation'].includes(k),
      ),
    ),
    Boolean(
      message.audioBuffer ||
      message.repliedAudioBuffer ||
      sources.some((k) => k && ['voice', 'audio', 'video', 'video_note'].includes(k)),
    ),
  ];
}

/** One decision per turn, shared by early STT and regular generation. */
export class TurnBudget {
  private decision?: Promise<QuotaDecision | undefined>;
  private bypass = false;
  private settled = false;
  outcome?: ReplyOutcome;
  constructor(
    private readonly ctx: Context,
    private readonly services: Services,
    private readonly person: Person,
    private readonly context: ChatContext,
    private readonly message: IncomingMessage,
  ) {}

  admit(addressed: boolean, bypass: boolean) {
    if (!this.decision) this.bypass = bypass;
    return (this.decision ??= this.check(addressed));
  }

  private async check(addressed: boolean): Promise<QuotaDecision | undefined> {
    const { services, message, person, context, ctx } = this;
    if (
      !(await services.usage.isUnderLimit(
        actorKey(person.telegramId),
        message.messageText,
        ...mediaCostFlags(message),
      ))
    ) {
      if (addressed) {
        const limit = await services.usage.getLimit(actorKey(person.telegramId));
        await sendResponse(
          ctx,
          await localizeResponse(services, context.chatId, {
            text: 'usage_limit_exceeded',
            vars: { user_handle: person.userHandle, usage_limit: limit },
          }),
        );
      }
      return;
    }
    const quota: QuotaDecision = this.bypass
      ? { allowed: true, tokenReservation: 0 }
      : await services.quota.admitConversation({
          chatId: context.chatId,
          telegramId: person.telegramId,
          passive: !addressed,
        });
    if (quota.allowed) return quota;
    if (addressed)
      await sendResponse(
        ctx,
        await localizeResponse(services, context.chatId, {
          text: 'group_quota_exceeded',
          vars: { reason: quota.reason ?? 'limit', retry_after: quota.retryAfterSeconds ?? 0 },
        }),
      );
    return;
  }

  async settle() {
    if (this.settled) return;
    this.settled = true;
    const quota = await this.decision?.catch(() => undefined);
    if (!quota) return;
    const { services, person, context, message, outcome } = this;
    const metered = currentLlmUsage();
    const usage = metered?.calls ? metered : outcome?.usage;
    const inputTokens = usage?.inputTokens ?? 0;
    const outputTokens = usage?.outputTokens ?? 0;
    const tokens = inputTokens + outputTokens;
    const imageCalls = outcome?.imageCalls ?? 0;
    const speech = speechUsage(message);
    const transcriptionCalls = Math.max(
      speech.transcriptionCalls,
      outcome?.transcriptionCalls ?? 0,
    );
    const visionCalls = outcome?.visionCalls ?? 0;
    if (!this.bypass && (tokens || quota.tokenReservation)) {
      await services.quota
        .recordLlmTokens(context.chatId, tokens, quota.tokenReservation ?? 0, quota.reservationId)
        .catch((err) => log.error({ err }, 'group settlement failed'));
    }
    const modelAttempts = currentModelAttempts();
    if (!modelAttempts.length && !usage && !imageCalls && !transcriptionCalls && !visionCalls)
      return;
    await services.usage.record({
      ...(modelAttempts.length ? { modelAttempts } : {}),
      handle: actorKey(person.telegramId),
      chatId: context.chatId,
      provider: services.llm?.name ?? 'speech',
      model: outcome?.model ?? null,
      inputTokens,
      outputTokens,
      estimatedTokens: usage?.estimated ? tokens : 0,
      imageCalls,
      transcriptionCalls,
      audioSeconds: speech.audioSeconds,
      visionCalls,
      points: tokens + imageCalls * 100 + transcriptionCalls * 500,
      costEstimate: 0,
    });
  }
}
