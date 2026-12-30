import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { InputFile, type Api, type Context } from 'grammy';
import type { CommandResponse, SpeechResult } from '../domain/types.js';
import type { Services } from '../services/index.js';
import type { SpeechJob } from '../storage/repositories/speechJobs.js';
import { emptySpeech } from '../providers/voice/transcript.js';
import { actorKey } from '../utils/handles.js';
import { inRollout } from '../config/rollout.js';
import { childLogger } from '../utils/logger.js';
import {
  buildIncomingMessage,
  downloadFile,
  MAX_MEDIA_BYTES,
  scopedReply,
  telegramMedia,
} from './context.js';
import type { HandlerInput } from './handlers/types.js';
import { localizeResponse } from './render.js';
import {
  activeConsent,
  explicitlyQuotedSpeech,
  definiteVoiceRejection,
  parseSpeechArgs,
  speechConsent,
  speechResponse,
  type SpeechRequest,
} from './speech.js';

const log = childLogger('speech-jobs');
const digest = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 32);
function modelKey(services: Services, languageOverride?: SpeechRequest['language']): string {
  const { whisperBin, whisperModel, language, tinyAsr, engine, whisperAvailable } =
    services.config.voice.stt;
  if (tinyAsr && engine !== 'whisper') {
    const fallback = engine === 'auto' && whisperAvailable ? [whisperBin, whisperModel] : null;
    return digest(['tinyasr-v1', tinyAsr.version, fallback, languageOverride ?? language]);
  }
  return digest(['window-v1', whisperBin, whisperModel, languageOverride ?? language]);
}
function button(id: string, label: string) {
  return [[{ text: label, callback_data: 'stt_cancel|' + id }]];
}

/**
 * Runs after command admission. Neither an unapproved quoted sender nor malformed options
 * should cause a Telegram download. Store only the file reference for long local requests.
 */
type SpeechInput = Pick<HandlerInput, 'services' | 'context' | 'person' | 'message'>;
export async function prepareSpeechCommand(
  ctx: Context,
  input: SpeechInput & Pick<HandlerInput, 'args'>,
): Promise<CommandResponse | undefined> {
  return prepareSpeech(ctx, input, parseSpeechArgs(input.args));
}

export async function prepareSpeech(
  ctx: Context,
  input: SpeechInput,
  request: SpeechRequest | null,
): Promise<CommandResponse | undefined> {
  const { services, context, person } = input;
  if (!inRollout(services.config.env, context.chatId, 'speech')) return { text: 'stt_unavailable' };
  if (!request) return { text: 'stt_usage' };
  const msg = ctx.message;
  if (!msg) return { text: 'stt_missing' };
  const attached = telegramMedia(msg);
  const current =
    !explicitlyQuotedSpeech(input.message.messageText) &&
    attached &&
    ['audio', 'voice', 'video', 'video_note'].includes(attached.kind);
  const source = current ? 'current' : 'reply';
  const origin = current ? msg : scopedReply(msg);
  const file = origin && telegramMedia(origin);
  if (!origin || !file || !['audio', 'voice', 'video', 'video_note'].includes(file.kind))
    return { text: 'stt_missing' };
  if (
    request.remote &&
    (context.isGroup ||
      context.chatId !== person.telegramId ||
      (current ? person.telegramId : context.repliedToTelegramId) !== person.telegramId ||
      origin.forward_origin ||
      origin.is_automatic_forward ||
      origin.sender_chat ||
      file.kind !== 'voice')
  )
    return { text: 'stt_remote_forbidden' };
  if (request.remote ? !services.media.canTranscribeRemotely : !services.media.canTranscribe)
    return { text: request.remote ? 'stt_remote_unavailable' : 'stt_unavailable' };
  if ((file.file_size ?? 0) > MAX_MEDIA_BYTES) return { text: 'stt_too_large' };
  if (!current && (origin.forward_origin || origin.sender_chat || origin.is_automatic_forward))
    return { text: 'stt_revoked' };
  const consent = await speechConsent(input, source);
  if (!consent) return { text: 'stt_revoked' };
  const long =
    (file.duration ?? 0) > 30 ||
    (file.duration === undefined && Boolean(origin.document || (file.file_size ?? 0) > 256 * 1024));
  if (!long || request.remote) {
    const downloaded = await buildIncomingMessage(ctx, {
      voice: true,
      image: false,
      skipReplyMedia: Boolean(current),
      skipCurrentMedia: !current,
    });
    if (!(await activeConsent(services, consent, context))) return { text: 'stt_revoked' };
    Object.assign(input.message, downloaded);
    return;
  }
  if (!inRollout(services.config.env, context.chatId, 'background'))
    return { text: 'stt_queue_disabled' };
  const { chatId, threadId } = context;
  const scope = {
    botId: ctx.me.id,
    chatId,
    threadId: threadId ?? null,
    actorId: person.telegramId,
  };
  const id = digest([scope, msg.message_id]);
  const repo = services.storage.speechJobs;
  const language = await services.getLanguage(chatId);
  const queued = await repo.enqueue({
    ...scope,
    _id: id,
    requestId: msg.message_id,
    source,
    sourceId: origin.message_id,
    fileId: file.file_id,
    fileSize: file.file_size,
    model: modelKey(services, request.language),
    consent,
    ...request,
  });
  if (!queued) return { text: 'stt_duplicate' };
  return {
    text: 'stt_queued',
    customInlineKeyboard: button(id, services.localizer.t('stt_stop', {}, language) ?? 'Cancel'),
    onSentMessageIds: async (ids) => {
      if (ids[0]) await repo.attach(id, ids[0]);
    },
  };
}

/** One local background transcription per process, with a durable cross-process lease per job. */
export class SpeechWorker {
  private readonly owner = randomUUID();
  private timer?: NodeJS.Timeout;
  private active?: { id: string; controller: AbortController };
  private work?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly api: Api,
    private readonly botId: number,
    private readonly services: Services,
  ) {}

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => this.wake(), 3000);
    this.timer.unref();
    this.wake();
  }

  private wake(): void {
    if (this.work || this.stopping) return;
    this.work = this.runOnce()
      .catch(() => log.error('speech job loop failed'))
      .finally(() => {
        this.work = undefined;
      });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.active?.controller.abort();
    await this.work;
  }

  async cancel(ctx: Context): Promise<void> {
    const id = ctx.callbackQuery?.data?.split('|')[1];
    if (!id || !ctx.chat || !ctx.from || !ctx.msg?.message_id) return;
    const repo = this.services.storage.speechJobs;
    const scope = {
      botId: this.botId,
      chatId: ctx.chat.id,
      threadId: ctx.msg.message_thread_id ?? null,
      actorId: ctx.from.id,
    };
    const cancelled = await repo.cancel(id, scope, ctx.msg.message_id);
    const uncertain = !cancelled && (await repo.unconfirmed(id, scope, ctx.msg.message_id));
    if (cancelled && this.active?.id === id) this.active.controller.abort();
    const language = await this.services.getLanguage(ctx.chat.id);
    const text =
      this.services.localizer.t(
        cancelled ? 'stt_cancelled' : uncertain ? 'stt_delivery_unknown' : 'stt_inactive',
        {},
        language,
      ) ?? '';
    await ctx
      .answerCallbackQuery({ text, ...(uncertain ? { show_alert: true } : {}) })
      .catch(() => undefined);
    if (cancelled)
      await ctx
        .editMessageText(text, { reply_markup: { inline_keyboard: [] } })
        .catch(() => undefined);
  }

  private async allowed(job: SpeechJob): Promise<boolean> {
    if (
      job.botId !== this.botId ||
      !inRollout(this.services.config.env, job.chatId, 'speech') ||
      !inRollout(this.services.config.env, job.chatId, 'background') ||
      job.expiresAt.getTime() <= Date.now() ||
      !job.consent.some(({ id }) => id === job.actorId) ||
      !(await activeConsent(this.services, job.consent, job))
    )
      return false;
    const user = await this.services.storage.users.getByTelegramId(job.actorId);
    if (!user) return false;
    const person = { telegramId: job.actorId, userHandle: user.handle };
    const context = {
      chatId: job.chatId,
      threadId: job.threadId ?? undefined,
      isGroup: job.chatId < 0,
      isGroupAdmin: false,
      isBotMentioned: true,
      isReplyToBot: false,
    };
    return (
      this.services.isApproved(person, context) &&
      this.services.permissions.checkAll(['allowed_user', 'not_banned'], person, context)
    );
  }

  async runOnce(): Promise<void> {
    if (this.stopping || this.active) return;
    const repo = this.services.storage.speechJobs;
    await this.refreshProgress();
    if (this.stopping) return;
    const job = await repo.claim(this.botId, this.owner);
    if (!job) return;
    const id = job._id;
    const controller = new AbortController();
    const { signal } = controller;
    this.active = { id, controller };
    let handlingResult = false;
    const renew = async () =>
      !signal.aborted && (await this.allowed(job)) && (await repo.renew(id, this.owner));
    const heartbeat = setInterval(() => {
      void renew()
        .then((valid) => {
          if (!valid && !handlingResult) controller.abort();
        })
        .catch(() => {
          if (!handlingResult) controller.abort();
        });
    }, 15_000);
    heartbeat.unref();
    const finish = async (result: SpeechResult) => {
      handlingResult = true;
      clearInterval(heartbeat);
      return this.finish(job, result, signal);
    };
    try {
      if (this.stopping) return;
      if (!(await renew())) return;
      if (
        job.model !== modelKey(this.services, job.language) ||
        !this.services.media.canTranscribe
      ) {
        return await finish(emptySpeech(job.source, 'unsupported', 'unavailable'));
      }
      if (!(await this.services.usage.isUnderLimit(actorKey(job.actorId), '', false, true))) {
        return await finish(emptySpeech(job.source, 'unsupported', 'quota'));
      }
      let oversize = false;
      const deadline = AbortSignal.timeout(45_000);
      const buffer = await downloadFile(
        { api: this.api },
        job.fileId,
        job.fileSize,
        AbortSignal.any([signal, deadline]),
        () => {
          oversize = true;
        },
      ).catch(() => null);
      if (signal.aborted) return;
      if (!buffer)
        return await finish(
          deadline.aborted
            ? emptySpeech(job.source, 'timeout')
            : emptySpeech(job.source, 'unsupported', oversize ? 'too_large' : 'download'),
        );
      const language = await this.services.getLanguage(job.chatId);
      let lastProgress = 0;
      const result = await this.services.media.transcribeSpeech(buffer, {
        mode: 'local',
        ...(job.language ? { language: job.language } : {}),
        source: job.source,
        messageId: job.sourceId,
        signal,
        allowed: renew,
        resume: job.checkpoint,
        checkpoint: async (checkpoint) => {
          if (!(await repo.renew(id, this.owner, checkpoint))) {
            controller.abort();
            return;
          }
          if (job.progressId && Date.now() - lastProgress >= 10_000 && !signal.aborted) {
            lastProgress = Date.now();
            const text = this.services.localizer.t(
              'stt_progress',
              { seconds: Math.round(checkpoint.durationMs / 1000) },
              language,
            );
            const label = this.services.localizer.t('stt_stop', {}, language) ?? 'Cancel';
            if (text)
              await this.api
                .editMessageText(
                  job.chatId,
                  job.progressId,
                  text,
                  {
                    reply_markup: { inline_keyboard: button(id, label) },
                  },
                  AbortSignal.any([signal, AbortSignal.timeout(8_000)]) as Parameters<
                    Api['editMessageText']
                  >[4],
                )
                .catch(() => undefined);
          }
        },
      });
      if (!signal.aborted && result.status !== 'cancelled') await finish(result);
    } finally {
      clearInterval(heartbeat);
      this.active = undefined;
      if (this.stopping) await repo.release(id, this.owner);
      else if (await repo.leaveRunning(id, this.owner, 'cancelled')) {
        const language = await this.services.getLanguage(job.chatId);
        const text = this.services.localizer.t('stt_cancelled', {}, language);
        if (job.progressId && text)
          await this.api
            .editMessageText(job.chatId, job.progressId, text, {
              reply_markup: { inline_keyboard: [] },
            })
            .catch(() => undefined);
      }
    }
  }

  /** Retry only edits to the progress receipt, never the transcript itself. */
  private async refreshProgress(id?: string): Promise<void> {
    const repo = this.services.storage.speechJobs;
    const job = await repo.claimNotice(this.botId, id);
    if (!job) return;
    const progressId = job.progressId;
    if (progressId && progressId !== job.receipt) {
      const language = await this.services.getLanguage(job.chatId);
      const signal = AbortSignal.timeout(8_000) as Parameters<Api['editMessageText']>[4];
      try {
        if (job.state === 'outcome_unknown' && job.deliveryKind !== 'document') {
          // A lost response to an inline edit can mean this message already
          // contains the transcript. Only replace its keyboard, never its text.
          const label = this.services.localizer.t('stt_delivery_check', {}, language) ?? '⚠️';
          await this.api.editMessageReplyMarkup(
            job.chatId,
            progressId,
            {
              reply_markup: { inline_keyboard: button(job._id, label) },
            },
            signal,
          );
        } else {
          const key =
            job.state === 'done'
              ? 'stt_done'
              : job.state === 'cancelled'
                ? 'stt_cancelled'
                : job.state === 'failed'
                  ? 'stt_delivery_failed'
                  : 'stt_delivery_unknown';
          const text = this.services.localizer.t(key, {}, language);
          if (!text) return;
          await this.api.editMessageText(
            job.chatId,
            progressId,
            text,
            { reply_markup: { inline_keyboard: [] } },
            signal,
          );
        }
      } catch (error) {
        // A missing progress message cannot be edited. A transient failure
        // leaves noticeAt scheduled so another worker can finish after restart.
        if (!definiteVoiceRejection(error) || (error as { error_code: number }).error_code === 429)
          return;
      }
    }
    await repo.acknowledgeNotice(job._id);
  }

  private async finish(job: SpeechJob, result: SpeechResult, signal: AbortSignal): Promise<void> {
    const repo = this.services.storage.speechJobs;
    const language = await this.services.getLanguage(job.chatId);
    const response = await localizeResponse(
      this.services,
      job.chatId,
      speechResponse(result, { format: job.format, at: job.at }, language),
    );
    let receipt: number;
    const reply_markup = { inline_keyboard: [] };
    const options = {
      message_thread_id: job.threadId ?? undefined,
      reply_parameters: { message_id: job.requestId },
    };
    const text = response.text ?? '';
    const sendSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]) as Parameters<
      Api['sendDocument']
    >[3];
    const kind = response.documentBuffer ? 'document' : job.progressId ? 'inline' : 'message';
    if (
      signal.aborted ||
      !(await this.allowed(job)) ||
      !(await repo.leaveRunning(job._id, this.owner, 'sending', kind))
    )
      return;
    if (signal.aborted || !(await this.allowed(job)) || sendSignal?.aborted) {
      await repo.delivered(job._id, 'cancelled');
      return this.refreshProgress(job._id);
    }
    try {
      if (response.documentBuffer) {
        const sent = await this.api.sendDocument(
          job.chatId,
          new InputFile(response.documentBuffer, response.documentFilename),
          { ...options, caption: text },
          sendSignal,
        );
        receipt = sent.message_id;
      } else if (job.progressId) {
        await this.api.editMessageText(
          job.chatId,
          job.progressId,
          text,
          {
            reply_markup,
            link_preview_options: { is_disabled: true },
          },
          sendSignal,
        );
        receipt = job.progressId;
      } else {
        const sent = await this.api.sendMessage(
          job.chatId,
          text,
          {
            ...options,
            link_preview_options: { is_disabled: true },
          },
          sendSignal,
        );
        receipt = sent.message_id;
      }
      if (!Number.isSafeInteger(receipt) || receipt <= 0)
        throw new Error('Unconfirmed Telegram receipt');
    } catch (error) {
      await repo.delivered(job._id, definiteVoiceRejection(error) ? 'failed' : 'outcome_unknown');
      await Promise.all([this.account(job, result), this.refreshProgress(job._id)]);
      return;
    }
    await repo.delivered(job._id, 'done', receipt);
    await Promise.all([this.account(job, result), this.refreshProgress(job._id)]);
    log.info(
      {
        status: result.status,
        source: job.source,
        providerCalls: result.providerCalls,
        audioMs: result.durationMs,
      },
      'speech job complete',
    );
  }

  private async account(job: SpeechJob, result: SpeechResult): Promise<void> {
    const stt = this.services.config.voice.stt;
    const engine = result.engine ?? (stt.tinyAsr ? 'tinyasr' : 'whisper');
    if (result.attempts)
      await this.services.usage
        .record({
          handle: actorKey(job.actorId),
          chatId: job.chatId,
          provider: 'local',
          model:
            engine === 'mixed'
              ? 'tinyasr+whisper'
              : engine === 'tinyasr'
                ? engine
                : basename(stt.whisperModel),
          audioSeconds: (result.durationMs ?? 0) / 1000,
          transcriptionCalls: 1,
          points: 500,
        })
        .catch(() => log.warn('speech accounting failed'));
  }
}
