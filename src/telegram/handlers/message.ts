import { handleAnimeArchiveInteraction, sendArchiveResult } from './archiveDelivery.js';
export { archiveResultResponse } from './archiveDelivery.js';
import {
  mediaSizeNotice,
  shouldStopAfterDeterministicLinkMedia,
  linkMediaHandlerErrorResult,
  durationLimitVars,
  isUnambiguousUrlFastPath,
  mediaRehostFailureText,
  sameUrl,
} from './mediaRouting.js';
export {
  shouldStopAfterDeterministicLinkMedia,
  linkMediaHandlerErrorResult,
  formatMediaDuration,
  shouldInspectRepliedMedia,
  isUnambiguousUrlFastPath,
} from './mediaRouting.js';
import { inRollout } from '../../config/rollout.js';
import { replyWithoutHistory } from '../withoutHistory.js';
import { DeliveryJournal, requestedLinks } from '../delivery.js';
import { publishOnce } from '../../services/autonomousPoster.js';
import { isTelegramEntityParseError } from '../render.js';
import { TurnBudget } from '../turnBudget.js';
import { InlineKeyboard, InputFile, type Context as GrammyContext } from 'grammy';
import type { ChatContext, IncomingMessage, Person } from '../../domain/types.js';
import type { Services } from '../../services/index.js';
import type { Env } from '../../config/env.js';
import type { AddMessageMeta } from '../../storage/repositories/messages.js';
import { termsKeyboard, termsHeader } from './shared.js';
import {
  isTelegramReplyTargetMissingError,
  localizeResponse,
  sendResponse,
  scheduleDelete,
} from '../render.js';
import { fingerprint, escapeHtml } from '../../utils/text.js';
import { Cooldown } from '../../utils/rateLimit.js';
import { childLogger } from '../../utils/logger.js';
import { classifyMessage } from '../../ambient/classifier.js';
import type { LinkMediaResult } from '../../services/linkMedia.js';
import { extractUrls } from '../../providers/media/linkMedia/url.js';
import { extractJokePremises } from '../../brain/repetitionGuard.js';
import { ReplyGenerationUnavailableError } from '../../brain/responseGenerator.js';
import { compileOperationRequests } from '../../companion/capabilities/dispatch.js';
import { currentLlmUsage } from '../../providers/llm/requestContext.js';
import {
  parseAnimeArchiveConfirmationDecision,
  type AnimeArchivePreparationResult,
} from '../../anime/archive/service.js';
import { animeArchiveSourceLabel } from '../../anime/archive/types.js';
import {
  renderTelegramText,
  splitTelegramMarkdown,
  splitTelegramText,
  telegramPlainText,
} from '../format.js';
import { buildInlineKeyboard } from '../keyboards.js';
import { cacheGeneratedImagePrompt } from '../../services/imagePromptCache.js';
import { cacheCodeSnippet } from '../../services/codeSnippetCache.js';
import { isRefusal } from '../../services/modelRouter.js';
import { ImageProgressReporter } from '../imageProgress.js';
import { definiteVoiceRejection, speechStillAllowed } from '../speech.js';
import { handleActiveGames } from './activeGames.js';
import { loadMessageHistory } from './messageHistory.js';
import { prepareIncomingMedia } from './incomingMedia.js';

const log = childLogger('message');

// Rate-limit the "request approval" DM notice so a non-approved user cannot spam it out of the bot.
const dmInfoCooldown = new Cooldown(30 * 60 * 1000);

export { splitTelegramText };

export interface MessageDeps {
  services: Services;
  env: Env;
  botUsername: string;
}

function buildImagePlaygroundKeyboard(params: {
  prompt?: string;
  profile?: string;
  aspectRatio?: '16:9' | '9:16' | '1:1';
}): InlineKeyboard {
  const promptId = cacheGeneratedImagePrompt({
    prompt: params.prompt ?? 'creative image',
    profile: params.profile,
    aspectRatio: params.aspectRatio,
  });
  return new InlineKeyboard()
    .text('🎨 Altro Stile', `sample_style|${promptId}`)
    .text('🔁 Remix', `sample_remix|${promptId}`)
    .row()
    .text('📐 16:9', `sample_ratio|16:9|${promptId}`)
    .text('📐 9:16', `sample_ratio|9:16|${promptId}`)
    .text('📐 1:1', `sample_ratio|1:1|${promptId}`);
}

function metaOf(person: Person, context: ChatContext): AddMessageMeta {
  const meta: AddMessageMeta = {
    telegramTopicId: context.threadId ?? null,
    telegramId: person.telegramId,
    mentionedHandles: context.mentionedHandles ?? [],
  };
  if (context.messageId !== undefined) meta.messageId = context.messageId;
  if (context.repliedToMessageId !== undefined) meta.replyToMessageId = context.repliedToMessageId;
  if (context.repliedToUserHandle !== undefined) meta.replyToHandle = context.repliedToUserHandle;
  return meta;
}

/**
 * Core conversational handler - drives the brain pipeline.
 *
 * permission → started + tracking/mention gate → terms gate → autoengage decision →
 * (not engaging but tracking ⇒ store) → usage check → model route → brain reply →
 * send → persist user+bot → record usage → record bot reply + brain debug → mark memory used.
 */
export async function handleMessage(
  ctx: GrammyContext,
  person: Person,
  context: ChatContext,
  message: IncomingMessage,
  deps: MessageDeps,
): Promise<void> {
  const meter = new TurnBudget(ctx, deps.services, person, context, message);
  try {
    await processMessage(ctx, person, context, message, deps, meter);
  } finally {
    await meter.settle().catch((err) => log.error({ err }, 'turn accounting failed'));
  }
}

async function processMessage(
  ctx: GrammyContext,
  person: Person,
  context: ChatContext,
  message: IncomingMessage,
  deps: MessageDeps,
  meter: TurnBudget,
): Promise<void> {
  const { services, env, botUsername } = deps;

  await services.initializeContext(person, context);

  if (!(await services.permissions.checkAll(['allowed_user', 'not_banned'], person, context))) {
    return;
  }

  const started = await services.conversation.isStarted(context.chatId);
  if (!started) return;
  const tracking = await services.conversation.isTrackingEnabled(context.chatId);
  let addressed = !context.isGroup || context.isBotMentioned || context.isReplyToBot;

  // terms gate
  if (await services.terms.hasDeclined(person.userHandle, person.telegramId)) return;
  if (!(await services.terms.hasAccepted(person.userHandle, person.telegramId))) {
    if (!addressed) return;
    const language = await services.getLanguage(context.chatId);
    const header = termsHeader();
    const localized = await localizeResponse(services, context.chatId, {
      text: 'terms_text',
      keyboard: termsKeyboard(services, language),
      ...(header ? { imageBuffer: header } : {}),
    });
    const sent = await sendResponse(ctx, localized);
    scheduleDelete(ctx, sent, 60_000); // personal prompt: self-destruct if not signed in 1 minute
    return;
  }

  // approval gate: the model only talks to admins, approved users, or approved community chats.
  // Non-approved DMs get the "request approval" notice (rate-limited); non-approved groups stay silent.
  if (!services.isApproved(person, context)) {
    if (!context.isGroup && addressed && dmInfoCooldown.tryAcquire(person.userHandle)) {
      const localized = await localizeResponse(services, context.chatId, {
        text: 'dm_info',
        vars: { admin_handle: services.adminContact() },
      });
      await sendResponse(ctx, localized);
    }
    return;
  }

  if (context.withoutHistory) {
    return replyWithoutHistory(ctx, services, person, context, message, meter, addressed);
  }

  if (await handleActiveGames({ ctx, services, person, context, message, addressed, botUsername }))
    return;

  let socialQuestionResolution: import('../../social/index.js').SocialQuestionResolution | null =
    null;
  const mediaUrls = message.messageText
    ? extractUrls(message.messageText, services.config.linkMedia.maxUrlsPerMessage)
    : [];
  // Keep lightweight diagnostic/test consumers that supply a partial Services facade inert.
  // Production always wires this service through createServices().
  const animeArchive = services.animeArchive;
  const archiveMatches = message.messageText
    ? (animeArchive?.classifyText(message.messageText) ?? [])
    : [];
  // Archive sources must never fall through to the generic short-form downloader. In mixed
  // messages we pass only the unrelated URLs to LinkMediaService, whose limits remain unchanged.
  const genericMediaUrls = mediaUrls.filter(
    (url) => !animeArchive || animeArchive.classifyUrl(url) === null,
  );
  const linkMediaAllowed =
    services.linkMedia.enabled && (await services.storage.chats.getLinkMedia(context.chatId));
  const pendingClarification = addressed
    ? await services.companionWork?.pendingContext(person, context)
    : null;
  const pureUrlFastPath =
    !pendingClarification &&
    isUnambiguousUrlFastPath(message.messageText ?? '', mediaUrls, botUsername);
  const linkMediaEnabled =
    linkMediaAllowed &&
    services.linkMedia.autoRehostEnabled &&
    genericMediaUrls.length > 0 &&
    pureUrlFastPath;
  const hasMediaUrl = linkMediaEnabled;
  const archiveConfirmation = parseAnimeArchiveConfirmationDecision(message.messageText ?? '');
  const hasArchiveInteraction =
    Boolean(animeArchive) &&
    (archiveConfirmation !== null || (archiveMatches.length > 0 && pureUrlFastPath));
  // Link rehosting is an independent per-chat feature: disabling conversation storage must not
  // disable the interceptor. Messages with neither an address nor a rehostable URL can stop here.
  if (!tracking && !addressed && !linkMediaEnabled && !hasArchiveInteraction) return;
  // Passive inference is an explicit per-chat opt-in. Without it, unaddressed traffic is stored
  // only as context and costs neither a model request nor a group quota turn.
  const autoengageEnabled =
    !addressed && tracking && (await services.storage.chats.getAutoengage(context.chatId));

  const bypassGroupPlan = services.bypassesGroupPlan(person, context);

  // A bare source URL and a correlated SI/NO confirmation are the only safe pre-Cortex archive
  // fast paths. Every URL accompanied by human instructions is classified semantically first.
  if (message.messageText && hasArchiveInteraction) {
    const archiveHandled = await handleAnimeArchiveInteraction(
      ctx,
      person,
      context,
      message.messageText,
      {
        services,
        archiveMatches,
        quotaBypass: bypassGroupPlan,
      },
    ).catch(async (err) => {
      log.warn({ err, chatId: context.chatId }, 'anime archive interaction failed');
      await sendResponse(ctx, {
        text: 'Non riesco ad avviare l’archivio in questo momento.',
        textFormat: 'plain',
      }).catch(() => undefined);
      return true;
    });
    const hasNonArchiveUrl = genericMediaUrls.length > 0;
    if (archiveHandled && !hasNonArchiveUrl) return;
  }

  // A recent unquoted answer becomes an addressed turn only after the answer evaluator binds it to
  // the exact persisted question. Ignoring a question and talking to somebody else must not summon
  // the bot. Exact Telegram replies are already addressed and can be evaluated later after voice STT.
  if (!addressed && tracking && message.messageText) {
    socialQuestionResolution = await services.socialQuestions
      ?.consumeAnswer({ person, context, messageText: message.messageText })
      .catch((err) => {
        log.debug(
          { err, chatId: context.chatId },
          'unquoted social question answer evaluation skipped',
        );
        return null;
      });
    if (socialQuestionResolution) addressed = true;
  }

  // Passive group traffic is retained as lightweight conversation context unless this specific
  // chat has opted into autoengage. That keeps background traffic free by default.
  if (!addressed && !autoengageEnabled && !hasMediaUrl) {
    if (tracking) {
      await services.conversation.addUserMessage(
        context.chatId,
        person.userHandle,
        {
          messageText: message.messageText || null,
          timestamp: message.timestamp,
          imageDescription: null,
          voiceDescription: null,
        },
        metaOf(person, context),
      );
    }
    log.debug({ chatId: context.chatId }, 'passive message stored without inference');
    return;
  }

  const { history, mode, modeName, modeDescription, recentReplies, recentNegativeFeedback } =
    await loadMessageHistory(services, person, context, message);
  const media = await prepareIncomingMedia({
    ctx,
    context,
    person,
    services,
    env,
    message,
    meter,
    addressed,
    bypassGroupPlan,
  });
  if (!media) return;
  const speechTurn = { message, services, context, person };
  const { language, authoredTextBeforeMedia, wasVoice } = media;

  // Link-media rehost: if the message has media URLs, download and re-upload them as Telegram
  // attachments. Unaddressed -> rehost and stop; addressed -> rehost + feed media context to the AI.
  // Honors the per-chat /linkmedia toggle (on by default).
  let initialLinkMedia: LinkMediaResult | undefined;
  let initialFailureNoticeMessageId: number | undefined;
  if (linkMediaEnabled && services.companionWork && genericMediaUrls.length <= 4) {
    const operations = compileOperationRequests(
      genericMediaUrls.map((url, index) => ({
        id: `operation:${index + 1}:link_media:resolve`,
        capabilityId: 'link_media',
        operationId: 'resolve',
        input: { query: url.toString(), args: { url: url.toString() } },
        purpose: 'Rehost the shared URL using the chat’s enabled auto-rehost policy',
        expectedOutputs: ['link'],
        effect: 'read',
        referentIds: [],
      })),
    );
    const input = {
      request: message.messageText ?? '',
      requestKey: `telegram:${ctx.me.id}:${ctx.update.update_id}`,
      requestTime: message.timestamp.toISOString(),
      language,
      person,
      context,
      recentMessages: [],
      quotaBypass: bypassGroupPlan,
      requestedActions: operations.map((operation) => ({
        tool: operation.capabilityId,
        query: operation.input.query,
        args: operation.input.args,
        reason: operation.purpose,
        operationRequest: operation,
      })),
    };
    if (inRollout(env, context.chatId, 'background') && services.companionWork.canDefer(input)) {
      const queued = await services.companionWork.submit(input, {
        botId: ctx.me.id,
        updateId: ctx.update.update_id,
      });
      const sent = await ctx.reply(queued.text);
      await services.companionWork.attachProgressMessage(
        queued.taskId,
        person,
        context,
        sent.message_id,
      );
      if (tracking)
        await services.conversation.addUserMessage(
          context.chatId,
          person.userHandle,
          {
            messageText: message.messageText || null,
            timestamp: message.timestamp,
            imageDescription: null,
            voiceDescription: null,
          },
          metaOf(person, context),
        );
      return;
    }
  }
  if (linkMediaEnabled && message.messageText) {
    initialLinkMedia = await services.linkMedia
      .handleMessage({
        ctx,
        person,
        context,
        text: genericMediaUrls.map(String).join('\n'),
        addressed,
        quotaBypass: bypassGroupPlan,
      })
      .catch((err) => {
        log.warn({ err }, 'link media handler failed');
        return linkMediaHandlerErrorResult(genericMediaUrls);
      });
    const linkMedia = initialLinkMedia;

    if (!linkMedia.handled && linkMedia.reason && linkMedia.reason !== 'no_supported_url') {
      log.info(
        { chatId: context.chatId, reason: linkMedia.reason },
        'link media did not rehost a detected URL',
      );
    }

    if ((linkMedia.failedUrls?.length ?? 0) > 0) {
      if (linkMedia.reason === 'quota_denied') {
        const notice =
          '⚠️ Quota media giornaliera esaurita per questo gruppo! I rehost e i download riprenderanno automaticamente dopo la mezzanotte (00:00).';
        initialFailureNoticeMessageId = (await ctx.reply(notice).catch(() => null))?.message_id;
      } else if (linkMedia.reason === 'size_exceeded') {
        const notice = mediaSizeNotice(services);
        initialFailureNoticeMessageId = (await ctx.reply(notice).catch(() => null))?.message_id;
      } else {
        const durationVars = durationLimitVars(linkMedia);
        const notice = await localizeResponse(services, context.chatId, {
          text: durationVars ? 'media_rehost_duration_exceeded' : 'media_rehost_auto_failed',
          ...(durationVars ? { vars: durationVars } : {}),
        });
        initialFailureNoticeMessageId = (await sendResponse(ctx, notice))?.message_id;
      }
    }

    if (linkMedia.handled && !bypassGroupPlan) {
      void services.quota
        ?.getMediaQuotaStatus?.(context.chatId)
        ?.then((mediaQuota) => {
          if (mediaQuota?.nearLimit) {
            const quotaAlert = `⚠️ *Attenzione quota rehost:* Posso rehostare al massimo altri ${mediaQuota.remainingCount} video o ${mediaQuota.remainingMb}MB oggi, poi dovrai aspettare domani per il reset della quota Telegram API.`;
            void ctx.reply(quotaAlert, { parse_mode: 'Markdown' }).catch(() => undefined);
          }
        })
        ?.catch(() => undefined);
    }

    if (linkMedia.injectedText) {
      message.messageText = `${message.messageText ? `${message.messageText}\n` : ''}[media context]: ${linkMedia.injectedText}`;
    }

    if (
      shouldStopAfterDeterministicLinkMedia({
        handled: linkMedia.handled,
        failedUrlCount: linkMedia.failedUrls?.length ?? 0,
        detectedUrlCount: genericMediaUrls.length,
        reason: linkMedia.reason,
        addressed,
        autoengageEnabled,
      })
    ) {
      if (tracking) {
        await services.conversation.addUserMessage(
          context.chatId,
          person.userHandle,
          {
            messageText: message.messageText || null,
            timestamp: message.timestamp,
            imageDescription: linkMedia.injectedText ?? null,
            voiceDescription: null,
          },
          metaOf(person, context),
        );
      }
      return;
    }
  }

  // A passive URL may fail to rehost (for example a social site demanding cookies). It must not
  // then fall through into the evaluator unless this chat explicitly enabled autoengage.
  if (!addressed && !autoengageEnabled) {
    if (tracking) {
      await services.conversation.addUserMessage(
        context.chatId,
        person.userHandle,
        {
          messageText: message.messageText || null,
          timestamp: message.timestamp,
          imageDescription: null,
          voiceDescription: null,
        },
        metaOf(person, context),
      );
    }
    return;
  }

  if (!addressed && !bypassGroupPlan && !(await services.quota.canPassiveReply(context.chatId))) {
    if (tracking) {
      await services.conversation.addUserMessage(
        context.chatId,
        person.userHandle,
        {
          messageText: message.messageText || null,
          timestamp: message.timestamp,
          imageDescription: null,
          voiceDescription: null,
        },
        metaOf(person, context),
      );
    }
    log.debug({ chatId: context.chatId }, 'passive quota exhausted before LLM scoring');
    return;
  }

  if (!(await speechStillAllowed(speechTurn))) return;
  const decision = await services.autoengage.decide(
    {
      person,
      context,
      currentMessage: message.messageText,
      modeName,
      modeDescription,
      history,
      userFacts: [],
      groupFacts: [],
      recentNegativeFeedback,
      // One regex pass: the bot is a little readier to jump in when it recognises the subject
      // than when it would just be interrupting. Gated on the same config as recall itself, so
      // disabling ambient recall also removes its influence on when the bot speaks.
      knownTopic:
        services.config.ambient.enabled &&
        classifyMessage(message.messageText ?? '', {
          minScore: services.config.ambient.minDomainScore,
          maxDomains: services.config.ambient.maxDomains,
        }).domains.length > 0,
      botUsername,
    },
    addressed,
    autoengageEnabled,
  );

  // not engaging → store as context (if tracking) and bail
  if (!decision.shouldReply) {
    if (tracking) {
      await services.conversation.addUserMessage(
        context.chatId,
        person.userHandle,
        {
          messageText: message.messageText || null,
          timestamp: message.timestamp,
          imageDescription: null,
          voiceDescription: null,
        },
        metaOf(person, context),
      );
    }
    log.debug({ chatId: context.chatId, reason: decision.reason }, 'not engaging');
    return;
  }

  const quota = await meter.admit(addressed, bypassGroupPlan);
  if (!quota) return;

  if (quota.thresholdAlert) {
    const alertText =
      quota.thresholdAlert === 'quota_90'
        ? `🚨 *Allerta secca:* siamo al 90% della quota giornaliera! Rimane solo il 10% dei messaggi (${quota.conversationsLeft ?? 0} rimasti su ${quota.totalConversations ?? 0}) prima che io vada in letargo fino a mezzanotte. Usateli con saggezza (o no)!`
        : `⚠️ *Occhio rega:* questa chat ha appena superato il 50% della quota giornaliera (${quota.conversationsLeft ?? 0} messaggi rimasti su ${quota.totalConversations ?? 0}). Cerchiamo di regolarci per non finire a secco prima di stasera!`;
    void ctx.reply(alertText, { parse_mode: 'Markdown' }).catch((err) => {
      log.warn({ err, chatId: context.chatId }, 'failed to send quota threshold alert');
    });
  }

  // Model routing (NSFW) followed by plan policy. Free is pinned to the economy model and cannot
  // escalate to a separate refusal fallback model.
  const chatNsfwMode = await services.storage.chats.getNsfwMode(
    context.chatId,
    env.LLM_NSFW_DEFAULT_MODE,
  );
  const route = services.modelRouter.route({
    chatNsfwMode,
    modeNsfw: mode?.nsfw ?? false,
    messageText: message.messageText,
    // Smart NSFW routing follows the active conversation, not the entire retained history. This
    // keeps an open adult discussion on the uncensored model without making one old sexual message
    // contaminate unrelated topics much later.
    contextText: history
      .slice(-8)
      .map((h) => h.message.messageText ?? '')
      .join(' '),
  });
  const plan = await services.planForTurn(person, context);
  const model = services.modelForPlan(plan, route.model);
  const freePlan = services.isFreePlan(plan);
  socialQuestionResolution ??= await services.socialQuestions
    ?.consumeAnswer({
      person,
      context,
      messageText: message.messageText ?? '',
      model,
    })
    .catch((err) => {
      log.debug({ err, chatId: context.chatId }, 'social question answer evaluation skipped');
      return null;
    });

  const actionKind = /disegn|genera|immagine|foto|pic|draw|illustr|meme/i.test(
    message.messageText ?? '',
  )
    ? 'upload_photo'
    : 'typing';
  await ctx.replyWithChatAction(actionKind).catch(() => undefined);
  const actionTimer = setInterval(() => {
    ctx.replyWithChatAction(actionKind).catch(() => undefined);
  }, 4000);
  actionTimer.unref();

  const journal = new DeliveryJournal();
  const botMessageIds: number[] = [];
  let startedSending = false;
  let pendingNaturalOfferId: string | undefined;
  let imageProgressReporter: ImageProgressReporter | null = null;
  const onImageProgress = async (update: { prompt: string; percent: number; stage?: string }) => {
    if (!imageProgressReporter) {
      imageProgressReporter = new ImageProgressReporter({
        api: ctx.api,
        chatId: context.chatId,
        replyToMessageId: ctx.message?.message_id,
        initialPrompt: update.prompt,
        prefix: "Sto generando un'immagine",
      });
      await imageProgressReporter.start(update.prompt);
    } else {
      await imageProgressReporter.update(update.percent, update.prompt, update.stage);
    }
  };
  try {
    const preferences = await services.storage.chats.get?.(context.chatId);
    const topicReplyLimit = preferences?.topicReplyLimits?.[String(context.threadId ?? 'main')];
    if (!(await speechStillAllowed(speechTurn))) return;
    const outcome = await services.reply.generateReply({
      ...(topicReplyLimit ? { topicReplyLimit } : {}),
      ...(ctx.me?.id !== undefined ? { botId: ctx.me.id } : {}),
      ...(ctx.update?.update_id !== undefined ? { updateId: ctx.update.update_id } : {}),
      person,
      context,
      message,
      originalMessageText: authoredTextBeforeMedia,
      botUsername,
      language,
      modeName,
      modeDescription,
      nsfwEnabled: chatNsfwMode !== 'off' || route.nsfw,
      allowVision: !freePlan,
      ...(socialQuestionResolution ? { socialQuestionResolution } : {}),
      model,
      ...(freePlan ? { internalModel: model } : {}),
      allowRefusalFallback: freePlan ? false : route.allowRefusalFallback,
      nsfwModel: freePlan ? undefined : services.modelRouter.nsfwModel,
      recentBotReplies: recentReplies,
      quotaBypass: bypassGroupPlan,
      passive: !addressed,
      allowLinkMedia: linkMediaAllowed,
      animeArchiveAdmin: services.isAnimeArchiveAdmin(person, context),
      allowCapabilityInstall: services.permissions.isBotAdminPerson(person),
      onImageProgress,
    });
    meter.outcome = outcome;
    if (!(await speechStillAllowed(speechTurn))) return;
    if (outcome.suppressed) {
      await (imageProgressReporter as ImageProgressReporter | null)
        ?.delete()
        .catch(() => undefined);
    }
    const meteredUsage = currentLlmUsage();
    if (meteredUsage?.calls) {
      outcome.usage = {
        inputTokens: meteredUsage.inputTokens,
        outputTokens: meteredUsage.outputTokens,
        estimated: meteredUsage.estimated,
      };
    }

    meter.outcome = outcome;
    if (outcome.privateMail) {
      // Never re-enter the generative, TTS, memory or debug path with a private mailbox response.
      if (
        outcome.suppressed ||
        !outcome.text.trim() ||
        !addressed ||
        !(await services.email.mayAccess(person, context))
      )
        return;
      startedSending = true;
      await ctx.reply(outcome.text.slice(0, 4000), {
        protect_content: true,
        link_preview_options: { is_disabled: true },
      });
      return;
    }
    if (outcome.suppressed) {
      await services.conversation.addUserMessage(
        context.chatId,
        person.userHandle,
        outcome.transcribedUserMessage,
        metaOf(person, context),
      );
      if (env.BRAIN_DEBUG_ENABLED) {
        await services.storage.brainDebug
          .record({
            chatId: context.chatId,
            telegramTopicId: context.threadId ?? null,
            ...(context.messageId !== undefined ? { inputMessageId: context.messageId } : {}),
            createdAt: new Date(),
            scene: outcome.scene,
            evaluation: outcome.evaluation,
            understanding: outcome.understanding,
            ...(outcome.cortex ? { cortex: outcome.cortex } : {}),
            providerSources: outcome.providerBundle.sources,
            providerBundle: outcome.providerBundle,
            ...(outcome.providerBundle.threadContext
              ? { threadContext: outcome.providerBundle.threadContext }
              : {}),
            retrievedMemories: [],
            plan: outcome.plan,
            styleVariant: outcome.styleVariant,
            candidates: [],
            ranked: [],
            repetitionChecks: [],
            finalText: '',
          })
          .catch((err) => log.debug({ err }, 'suppressed brain debug record failed'));
      }
      log.debug(
        { chatId: context.chatId, reason: outcome.evaluation.reason },
        'reply suppressed by evaluator',
      );
      return;
    }

    let naturalArchiveOffer:
      | Extract<AnimeArchivePreparationResult, { status: 'confirmation_required' }>
      | undefined;
    const archiveQueries = [
      ...new Set(outcome.animeArchiveLookup?.titles.map((title) => title.trim()).filter(Boolean)),
    ].slice(0, 3);
    if (!outcome.animeArchiveResult && archiveQueries.length > 0 && services.animeArchive.enabled) {
      const availabilitySignal = AbortSignal.timeout(7_000);
      for (const query of archiveQueries) {
        const availability = await services.animeArchive
          .prepareNaturalEpisodeOffer({
            query,
            ...(outcome.animeArchiveLookup?.episodeNumber !== undefined
              ? { expectedEpisodeNumber: outcome.animeArchiveLookup.episodeNumber }
              : {}),
            chatId: context.chatId,
            threadId: context.threadId,
            replyToMessageId: context.messageId,
            requesterTelegramId: person.telegramId,
            quotaBypass: bypassGroupPlan,
            signal: availabilitySignal,
          })
          .catch((err) => {
            log.debug({ err, chatId: context.chatId }, 'anime archive availability degraded');
            return null;
          });
        if (availability?.status === 'confirmation_required') {
          naturalArchiveOffer = availability;
          // Only a newly-created, not-yet-delivered offer belongs to this turn. An equivalent
          // offer may already back a visible prompt; a later failure while sending the factual
          // answer must not invalidate that existing prompt.
          pendingNaturalOfferId =
            availability.offer.confirmationMessageId === null ? availability.offer.id : undefined;
          break;
        }
        if (availabilitySignal.aborted) break;
      }
    }
    const finalText = outcome.text;
    const replyTo = ctx.message?.message_id;
    const replyOpts = replyTo ? { reply_parameters: { message_id: replyTo } } : {};
    let botMessageId: number | undefined;
    let socialQuestionMessageId: number | undefined;

    const rememberBotMessage = (messageId: number): void => {
      if (!botMessageIds.includes(messageId)) botMessageIds.push(messageId);
      botMessageId ??= messageId;
    };
    for (const messageId of initialLinkMedia?.messageIds ?? []) rememberBotMessage(messageId);
    if (initialFailureNoticeMessageId !== undefined)
      rememberBotMessage(initialFailureNoticeMessageId);
    if (finalText.trim().length > 0) {
      log.info(
        {
          chatId: context.chatId,
          messageId: context.messageId,
          model: outcome.model,
          chars: finalText.length,
          lines: finalText.split(/\r?\n/).length,
          inputTokens: outcome.usage.inputTokens,
          outputTokens: outcome.usage.outputTokens,
          estimatedUsage: outcome.usage.estimated,
          styleVariant: outcome.styleVariant,
          action: outcome.evaluation.action,
        },
        'sending final text reply',
      );
    }
    const hasExplicitArtifact = Boolean(
      outcome.generatedArtifacts?.length ||
      outcome.music ||
      outcome.linkMediaUrl ||
      outcome.animeArchiveResult ||
      outcome.audioBuffer ||
      outcome.imageBuffer ||
      outcome.imageUrl ||
      outcome.videoBuffer,
    );
    const suppressContradictoryRefusal = hasExplicitArtifact && isRefusal(finalText);
    const textToSend = suppressContradictoryRefusal ? '' : finalText;
    startedSending = true;
    if (suppressContradictoryRefusal) {
      log.warn(
        { chatId: context.chatId, messageId: context.messageId },
        'suppressed contradictory refusal text because explicit media artifact was generated',
      );
    }
    if (textToSend.trim().length > 0) {
      const ttsCfg = services.config.voice.tts;
      const wantVoiceReply =
        !hasExplicitArtifact &&
        !outcome.companionTaskId &&
        !outcome.socialQuestion &&
        services.tts.enabled &&
        textToSend.length <= ttsCfg.maxChars &&
        ((wasVoice && ttsCfg.replyToVoice) || Math.random() < ttsCfg.autoVoiceProbability);
      let voiceSent = false;
      if (wantVoiceReply) {
        const ogg = await services.tts.synth(textToSend, language);
        if (!(await speechStillAllowed(speechTurn))) return;
        if (ogg) {
          try {
            const sent = await ctx.replyWithVoice(new InputFile(ogg), replyOpts);
            rememberBotMessage(sent.message_id);
            journal.record('voice_text', [sent.message_id]);
            voiceSent = true;
          } catch (error) {
            if (!definiteVoiceRejection(error)) {
              log.warn('voice delivery uncertain, suppressing duplicate text');
              return;
            }
            log.info('voice rejected, sending generated text instead');
          }
        }
      }
      if (!voiceSent) {
        const chunks = splitTelegramMarkdown(textToSend);
        let entityKeyboard = buildEntityLinkKeyboard(outcome.providerBundle.sources, textToSend);
        const repliedText = context.repliedToText;
        const userSnippet =
          extractCodeSnippet(message.messageText) ?? extractCodeSnippet(repliedText);
        if (
          userSnippet &&
          /fix|bug|error|err|patch|ottimizz|correz|funziona|syntax|problema|crash|refactor/i.test(
            (message.messageText ?? '') + ' ' + finalText,
          )
        ) {
          const snippetId = cacheCodeSnippet(userSnippet, message.messageText);
          entityKeyboard ??= new InlineKeyboard();
          entityKeyboard.row().text('💡 Suggerisci Fix', `code_patch|${snippetId}`);
        }
        for (const [index, chunk] of chunks.entries()) {
          const isLast = index === chunks.length - 1;
          const rendered = renderTelegramText(chunk, 'markdown');
          const options = {
            ...(index === 0 ? replyOpts : {}),
            ...(isLast && entityKeyboard ? { reply_markup: entityKeyboard } : {}),
            parse_mode: rendered.parseMode,
          };
          const sent = await publishOnce(
            index === 0 ? outcome.newsDelivery : undefined,
            async () => {
              try {
                return await ctx.reply(rendered.text, options);
              } catch (error) {
                const missing = index === 0 && isTelegramReplyTargetMissingError(error);
                if (!missing && !isTelegramEntityParseError(error)) throw error;
                return ctx.reply(telegramPlainText(chunk, 'markdown'), {
                  ...(index === 0 && !missing ? replyOpts : {}),
                  ...(isLast && entityKeyboard ? { reply_markup: entityKeyboard } : {}),
                });
              }
            },
          );
          if (!sent) return;
          journal.record('text', [sent.message_id]);
          rememberBotMessage(sent.message_id);
        }
        if (outcome.socialQuestion) socialQuestionMessageId = botMessageIds.at(-1);
        log.info(
          {
            chatId: context.chatId,
            inputMessageId: context.messageId,
            botMessageId,
            chars: finalText.length,
            chunks: chunks.length,
          },
          'text reply sent',
        );
      }
    }
    if (outcome.animeArchiveResult) {
      const archiveMessageIds = await sendArchiveResult(ctx, services, outcome.animeArchiveResult);
      for (const messageId of archiveMessageIds) rememberBotMessage(messageId);
    }
    if (naturalArchiveOffer) {
      const previousMessageId = naturalArchiveOffer.offer.confirmationMessageId;
      const source = animeArchiveSourceLabel(naturalArchiveOffer.series.source);
      const episode = naturalArchiveOffer.episode?.number;
      const promptText = [
        `${source}${episode ? ` · episodio ${episode}` : ''}: ${naturalArchiveOffer.series.canonicalUrl}`,
        'Vuoi che te lo rehosti qui?',
      ].join('\n');
      const prompt = await ctx
        .reply(promptText, {
          ...replyOpts,
          reply_markup: buildInlineKeyboard(naturalArchiveOffer.keyboard),
        })
        .catch(async (err) => {
          log.warn({ err, chatId: context.chatId }, 'natural anime archive prompt send failed');
          if (previousMessageId === null) {
            await services.animeArchive
              .invalidateOffer(naturalArchiveOffer.offer.id)
              .catch(() => undefined);
          }
          return null;
        });
      if (prompt) {
        const attachment = await services.animeArchive
          .replaceConfirmationMessage(naturalArchiveOffer.offer.id, prompt.message_id)
          .catch((err) => {
            log.warn({ err }, 'natural anime archive confirmation message attach failed');
            return null;
          });
        if (attachment) {
          pendingNaturalOfferId = undefined;
          rememberBotMessage(prompt.message_id);
          if (
            attachment.replacedMessageId !== null &&
            attachment.replacedMessageId !== prompt.message_id
          ) {
            await ctx.api
              .deleteMessage(context.chatId, attachment.replacedMessageId)
              .catch(() => undefined);
          }
        } else {
          await ctx.api.deleteMessage(context.chatId, prompt.message_id).catch(() => undefined);
          if (previousMessageId === null) {
            await services.animeArchive
              .invalidateOffer(naturalArchiveOffer.offer.id)
              .catch(() => undefined);
          }
        }
      }
      // Either this prompt is attached, the previous equivalent prompt remains attached, or the
      // new undelivered offer has been invalidated. The outer failure guard need not touch it.
      pendingNaturalOfferId = undefined;
    }
    const hasGeneratedArtifacts = Boolean(
      outcome.generatedArtifacts?.some(
        (artifact) => artifact.kind !== 'link_media' && artifact.kind !== 'anime_archive',
      ),
    );
    if (outcome.music && !hasGeneratedArtifacts) {
      const replyToMusic = ctx.message?.message_id;
      const musicReplyOpts = replyToMusic ? { reply_parameters: { message_id: replyToMusic } } : {};
      const captionHead = outcome.music.url
        ? `🎵 <a href="${outcome.music.url}">${escapeHtml(outcome.music.title)}</a>`
        : `🎵 ${escapeHtml(outcome.music.title)}`;
      const captionTail = outcome.music.truncated
        ? `\n(taglio ai primi ${Math.round(services.config.music.maxDurationSeconds / 60)} min)`
        : '';
      const sent = await journal.attempt('music', () =>
        ctx.replyWithVoice(new InputFile(outcome.music!.ogg), {
          ...musicReplyOpts,
          caption: captionHead + captionTail,
          parse_mode: 'HTML',
        }),
      );
      if (sent) rememberBotMessage(sent.message_id);
    }
    for (const url of requestedLinks(outcome)) {
      const wasAttempted = initialLinkMedia?.attemptedUrls?.some((link) => sameUrl(link, url));
      if (initialLinkMedia?.handledUrls?.some((link) => sameUrl(link, url))) {
        const ids = initialLinkMedia.messageIds ?? [];
        journal.record('link_media', ids, ids.length ? 'delivered' : 'unknown');
        continue;
      }
      const result = wasAttempted
        ? initialLinkMedia
        : await services.linkMedia
            .rehostUrl({
              ctx,
              context,
              url,
              addressed: true,
              quotaBypass: bypassGroupPlan,
            })
            .catch(() => undefined);
      const ids = result?.messageIds ?? [];
      for (const id of ids) rememberBotMessage(id);
      journal.record('link_media', ids, result?.handled && ids.length ? 'delivered' : 'unknown');
      if (
        result &&
        !result.handled &&
        !(wasAttempted && initialFailureNoticeMessageId !== undefined)
      ) {
        const notice = await ctx.reply(
          mediaRehostFailureText(services, result, url, language),
          replyOpts,
        );
        rememberBotMessage(notice.message_id);
      }
    }
    if (outcome.audioBuffer && !hasGeneratedArtifacts) {
      const sent = await journal.attempt('voice', () =>
        ctx.replyWithVoice(new InputFile(outcome.audioBuffer!), replyOpts),
      );
      if (sent) rememberBotMessage(sent.message_id);
    }

    if ((outcome.imageBuffer || outcome.imageUrl) && !hasGeneratedArtifacts) {
      const photo = outcome.imageBuffer ? new InputFile(outcome.imageBuffer) : outcome.imageUrl!;
      const playgroundKb = buildImagePlaygroundKeyboard({
        prompt: outcome.imagePrompt,
        profile: outcome.imageProfile,
        aspectRatio: outcome.imageAspectRatio as '16:9' | '9:16' | '1:1' | undefined,
      });

      const imageOptions = {
        ...replyOpts,
        ...(outcome.imageSpoiler ? { has_spoiler: true } : {}),
        reply_markup: playgroundKb,
      };
      const sent = await journal.attempt('image', () => ctx.replyWithPhoto(photo, imageOptions));
      if (sent) rememberBotMessage(sent.message_id);
      if (imageProgressReporter) {
        await (imageProgressReporter as ImageProgressReporter).delete().catch(() => undefined);
      }
    }
    if (outcome.videoBuffer && !hasGeneratedArtifacts) {
      // supports_streaming + poster => inline autoplaying clip instead of a downloadable file
      const meta = outcome.videoMeta ?? {};
      const sent = await journal.attempt('video', () =>
        ctx.replyWithVideo(new InputFile(outcome.videoBuffer!), {
          supports_streaming: true,
          ...(outcome.videoSpoiler ? { has_spoiler: true } : {}),
          ...(typeof meta.width === 'number' ? { width: meta.width } : {}),
          ...(typeof meta.height === 'number' ? { height: meta.height } : {}),
          ...(typeof meta.duration === 'number' ? { duration: meta.duration } : {}),
          ...(meta.thumbnail ? { thumbnail: new InputFile(meta.thumbnail) } : {}),
        }),
      );
      if (sent) rememberBotMessage(sent.message_id);
    }
    for (const artifact of outcome.generatedArtifacts ?? []) {
      if (artifact.kind === 'link_media' || artifact.kind === 'anime_archive') continue;
      const sent = await journal.attempt(artifact.kind, async () =>
        artifact.kind === 'document'
          ? await ctx.replyWithDocument(new InputFile(artifact.buffer, artifact.name), replyOpts)
          : artifact.kind === 'image'
            ? await ctx.replyWithPhoto(new InputFile(artifact.buffer), {
                ...replyOpts,
                has_spoiler: artifact.spoiler,
                reply_markup: buildImagePlaygroundKeyboard({
                  prompt: artifact.prompt ?? outcome.imagePrompt,
                  profile: artifact.profile ?? outcome.imageProfile,
                  aspectRatio: (artifact.aspectRatio ?? outcome.imageAspectRatio) as
                    | '16:9'
                    | '9:16'
                    | '1:1'
                    | undefined,
                }),
              })
            : artifact.kind === 'video'
              ? await ctx.replyWithVideo(new InputFile(artifact.buffer), {
                  ...replyOpts,
                  has_spoiler: artifact.spoiler,
                  supports_streaming: true,
                })
              : await ctx.replyWithVoice(
                  new InputFile(artifact.kind === 'music' ? artifact.result.ogg : artifact.buffer),
                  replyOpts,
                ),
      );
      if (sent) rememberBotMessage(sent.message_id);
    }
    if (journal.partial) {
      const missing = journal.receipts.filter(
        (r) => r.status !== 'delivered' && r.kind !== 'link_media',
      );
      if (missing.length) {
        const alert = await ctx
          .reply(
            language.startsWith('it')
              ? `Consegna non confermata per ${missing.length} allegati. Verifica prima di riprovare.`
              : `Delivery unconfirmed for ${missing.length} attachments. Check before retrying.`,
            replyOpts,
          )
          .catch(() => undefined);
        if (alert) rememberBotMessage(alert.message_id);
      }
    }
    if (imageProgressReporter) {
      await (imageProgressReporter as ImageProgressReporter).delete().catch(() => undefined);
    }
    if (outcome.companionTaskId && services.companionWork) {
      const progressId = journal.receipts.find(
        (receipt) => receipt.status === 'delivered' && receipt.kind === 'text',
      )?.messageIds[0];
      for (const messageId of botMessageIds) {
        if (messageId === progressId && outcome.styleVariant === 'companion:queued') {
          await services.companionWork.attachProgressMessage(
            outcome.companionTaskId,
            person,
            context,
            messageId,
          );
        } else {
          await services.companionWork.attachMessage(
            outcome.companionTaskId,
            person,
            context,
            messageId,
          );
        }
      }
    }
    if (outcome.socialQuestion && socialQuestionMessageId !== undefined) {
      await services.socialQuestions
        ?.attachMessage(outcome.socialQuestion.id, socialQuestionMessageId)
        .catch((err) =>
          log.warn(
            { err, chatId: context.chatId, questionId: outcome.socialQuestion?.id },
            'social question message attach failed',
          ),
        );
    }
    await Promise.all(
      botMessageIds.map((messageId) =>
        services.threadTracker
          .attachMessage(context.chatId, outcome.threadState?.currentThread?.threadId, messageId)
          .catch((err) => log.debug({ err }, 'thread bot-message attach failed')),
      ),
    );

    // persist user + bot messages (with ids for windows + mining)
    if (!(await speechStillAllowed(speechTurn))) return;
    await services.conversation.addUserMessage(
      context.chatId,
      person.userHandle,
      outcome.transcribedUserMessage,
      metaOf(person, context),
    );
    if (!botMessageIds.length) return;
    const deliveredText = journal.has('text') || journal.has('voice_text') ? textToSend : '';
    await services.conversation.addBotMessage(
      context.chatId,
      {
        messageText: deliveredText || null,
        timestamp: message.timestamp,
        imageDescription: journal.has('image') ? 'generated image' : null,
        voiceDescription: journal.has('music')
          ? (outcome.music?.title ?? 'music')
          : journal.has('link_media')
            ? 'downloaded media'
            : journal.has('voice')
              ? 'voice note'
              : null,
      },
      {
        telegramTopicId: context.threadId ?? null,
        ...(botMessageId !== undefined ? { messageId: botMessageId } : {}),
      },
    );

    // record bot reply (repetition guard + feedback) + brain debug + memory usage
    const reply: import('../../brain/types.js').BotReplyRecord = {
      chatId: context.chatId,
      recipientHandle: person.userHandle,
      telegramTopicId: context.threadId ?? null,
      deliveries: journal.receipts,
      text: deliveredText,
      normalizedText: deliveredText.toLowerCase().replace(/\s+/g, ' ').trim(),
      fingerprint: fingerprint(deliveredText),
      createdAt: new Date(),
      styleVariant: outcome.styleVariant,
      ...(outcome.plan.comedyStrategy ? { comedyStrategy: outcome.plan.comedyStrategy } : {}),
      jokePremises: extractJokePremises(deliveredText),
      ...(outcome.plan.socialSignal?.situation
        ? { socialSituation: outcome.plan.socialSignal.situation }
        : {}),
      usedMemoryIds: outcome.usedMemoryIds,
      model: outcome.model,
    };
    if (botMessageId !== undefined) reply.messageId = botMessageId;
    if (botMessageIds.length > 0) reply.messageIds = botMessageIds;
    await services.storage.botReplies.record(reply);

    if (env.BRAIN_DEBUG_ENABLED) {
      await services.storage.brainDebug
        .record({
          chatId: context.chatId,
          telegramTopicId: context.threadId ?? null,
          ...(context.messageId !== undefined ? { inputMessageId: context.messageId } : {}),
          createdAt: new Date(),
          scene: outcome.scene,
          evaluation: outcome.evaluation,
          understanding: outcome.understanding,
          ...(outcome.cortex ? { cortex: outcome.cortex } : {}),
          providerSources: outcome.providerBundle.sources,
          providerBundle: outcome.providerBundle,
          ...(outcome.providerBundle.threadContext
            ? { threadContext: outcome.providerBundle.threadContext }
            : {}),
          retrievedMemories: outcome.retrieved.map((m) => ({
            id: m.item._id ?? '',
            text: m.item.text,
            relevance: m.relevance,
            reason: m.reason,
            ...(m.cosineScore !== undefined ? { cosineScore: m.cosineScore } : {}),
          })),
          plan: outcome.plan,
          styleVariant: outcome.styleVariant,
          candidates: outcome.candidates,
          ranked: outcome.ranked,
          repetitionChecks: outcome.repetitionChecks,
          finalText: deliveredText,
        })
        .catch((err) => log.debug({ err }, 'brain debug record failed'));
    }

    if (outcome.usedMemoryIds.length > 0) {
      await services.lore.markUsed(outcome.usedMemoryIds).catch(() => undefined);
    }
    if (outcome.imageCalls > 0) {
      await services.storage.media.record({
        chatId: context.chatId,
        handle: person.userHandle,
        direction: 'outbound',
        kind: 'image',
        description: 'generated image',
        ...(outcome.imageUrl ? { url: outcome.imageUrl } : {}),
      });
    }

    services.autoengage.noteReply(context.chatId, person.userHandle);
  } catch (err) {
    if (pendingNaturalOfferId) {
      await services.animeArchive.invalidateOffer(pendingNaturalOfferId).catch(() => undefined);
    }
    if (startedSending || botMessageIds.length) {
      log.error(
        {
          chatId: context.chatId,
          receipts: botMessageIds.length,
          error: err instanceof Error ? err.name : 'unknown',
        },
        'delivery or post-delivery operation failed, no replay',
      );
      return;
    }
    log.error({ err }, 'reply generation failed');
    const localized = await localizeResponse(services, context.chatId, {
      text:
        err instanceof ReplyGenerationUnavailableError
          ? 'generation_unavailable'
          : 'generation_failed',
    });
    await sendResponse(ctx, localized).catch(() => undefined);
  } finally {
    clearInterval(actionTimer);
    if (imageProgressReporter) {
      await (imageProgressReporter as ImageProgressReporter).delete().catch(() => undefined);
    }
  }
}

/**
 * Build inline keyboard with direct links to Hugging Face or GitHub entities
 * when they are mentioned in the reply or ground sources.
 */
function buildEntityLinkKeyboard(
  sources: readonly string[] = [],
  text = '',
): InlineKeyboard | undefined {
  const urls = new Set<string>();
  const entityUrlRegex =
    /^https?:\/\/(?:www\.)?(?:huggingface\.co|github\.com|civitai\.com|arxiv\.org)\/[\w./-]+/i;
  for (const source of sources) {
    if (entityUrlRegex.test(source)) {
      urls.add(source);
    }
  }
  const textMatches =
    text.match(
      /https?:\/\/(?:www\.)?(?:huggingface\.co|github\.com|civitai\.com|arxiv\.org)\/[\w./-]+/gi,
    ) || [];
  for (const match of textMatches) {
    urls.add(match);
  }
  if (urls.size === 0) return undefined;

  const kb = new InlineKeyboard();
  let count = 0;
  for (const url of urls) {
    if (count >= 3) break;
    if (/huggingface\.co/i.test(url)) {
      const match = url.match(/huggingface\.co\/(?:models\/|datasets\/)?([^/?#]+(?:\/[^/?#]+)?)/i);
      const name = match ? match[1] : 'Hugging Face';
      kb.url(`🤗 HF: ${name?.slice(0, 24)}`, url);
      count++;
    } else if (/github\.com/i.test(url)) {
      const match = url.match(/github\.com\/([^/?#]+\/[^/?#]+)/i);
      const name = match ? match[1] : 'GitHub';
      kb.url(`⭐ GH: ${name?.slice(0, 24)}`, url);
      count++;
    } else if (/civitai\.com/i.test(url)) {
      const match = url.match(/civitai\.com\/models\/(\d+)/i);
      const id = match ? match[1] : 'Model';
      kb.url(`🎨 Civitai #${id}`, url);
      count++;
    } else if (/arxiv\.org/i.test(url)) {
      const match = url.match(/arxiv\.org\/(?:abs|pdf)\/([0-9.]+)/i);
      const id = match ? match[1] : 'Paper';
      kb.url(`📄 ArXiv: ${id}`, url);
      count++;
    }
  }
  return count > 0 ? kb : undefined;
}

function extractCodeSnippet(text?: string): string | null {
  if (!text) return null;
  const match = text.match(/```(?:[a-z0-9_+-]*\n)?([\s\S]+?)```/i);
  const snippet = match?.[1]?.trim();
  if (snippet && snippet.length > 10) {
    return snippet;
  }
  const lines = text.split('\n');
  if (lines.length >= 3) {
    const codeLike = lines.filter((l) =>
      /^\s*(?:const|let|var|function|def|import|class|return|if\s*\(|for\s*\(|\{|\}|<[a-z]+>)/i.test(
        l,
      ),
    );
    if (codeLike.length >= 2) return text.trim();
  }
  return null;
}
