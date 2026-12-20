import { InlineKeyboard, InputFile, type Context as GrammyContext } from 'grammy';
import type { ChatContext, CommandResponse, IncomingMessage, Person } from '../../domain/types.js';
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
import { extractUrls, mediaUrlKey } from '../../providers/media/linkMedia/url.js';
import { extractJokePremises } from '../../brain/repetitionGuard.js';
import { ReplyGenerationUnavailableError } from '../../brain/responseGenerator.js';
import { inferTextFeedback } from '../../brain/textFeedback.js';
import { compileOperationRequests } from '../../companion/capabilities/dispatch.js';
import { currentLlmUsage } from '../../providers/llm/requestContext.js';
import {
  parseAnimeArchiveConfirmationDecision,
  type AnimeArchiveAvailabilityCandidate,
  type AnimeArchiveConfirmationResult,
  type AnimeArchivePreparationResult,
  type AnimeArchiveServiceRejectReason,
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
import { classifyParoliereIntent } from '../../games/paroliere/cortex.js';
import { classifyCruciverbaIntent } from '../../games/cruciverba/intent.js';

const log = childLogger('message');

// Rate-limit the "request approval" DM notice so a non-approved user cannot spam it out of the bot.
const dmInfoCooldown = new Cooldown(30 * 60 * 1000);

export { splitTelegramText };

export interface MessageDeps {
  services: Services;
  env: Env;
  botUsername: string;
}

/**
 * The deterministic link pipeline owns download success/failure. Conversation inference may run
 * only after a successful rehost (when addressed or passive replies are enabled); otherwise an
 * agent could mistake a merely resolved URL for a delivered Telegram media artifact.
 */
export function shouldStopAfterDeterministicLinkMedia(input: {
  handled: boolean;
  failedUrlCount: number;
  /** URLs found before entering the handler; remains trustworthy if the handler itself throws. */
  detectedUrlCount?: number;
  reason?: string;
  addressed: boolean;
  autoengageEnabled: boolean;
}): boolean {
  if (!input.handled && input.failedUrlCount > 0) return true;
  // A thrown handler cannot report its own attempted/failed URLs reliably. The caller still knows
  // whether it invoked the handler for a detected URL, so fail closed instead of letting an agent
  // describe a media artifact that was never delivered.
  if (!input.handled && input.reason === 'handler_error' && (input.detectedUrlCount ?? 0) > 0) {
    return true;
  }
  return input.handled && !input.addressed && !input.autoengageEnabled;
}

/** Preserve deterministic ownership of every detected URL when the rehost handler itself fails. */
export function linkMediaHandlerErrorResult(urls: readonly URL[]): LinkMediaResult {
  const attemptedUrls = [...new Set(urls.map(String))];
  return {
    handled: false,
    reason: 'handler_error',
    ...(attemptedUrls.length > 0 ? { attemptedUrls, failedUrls: attemptedUrls } : {}),
  };
}

/** Human-readable bounded-media durations without invoking the conversational model. */
export function formatMediaDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`
    : `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
}

function durationLimitVars(result: LinkMediaResult): Record<string, string> | undefined {
  if (result.reason !== 'duration_exceeded' || !result.durationLimit) return undefined;
  return {
    duration: formatMediaDuration(result.durationLimit.durationSeconds),
    limit: formatMediaDuration(result.durationLimit.maxDurationSeconds),
  };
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

function explicitlyTargetsRepliedMedia(text: string): boolean {
  return /\b(?:trascrivi|trascrizione|cosa (?:dice|ha detto)|che (?:dice|ha detto)|audio|video|vocale|media)\b.{0,50}\b(?:a cui rispondo|citato|reply|sopra|quello|quella)\b|\b(?:a cui rispondo|messaggio citato|reply)\b.{0,50}\b(?:audio|video|vocale|media|trascrivi)\b/iu.test(
    text,
  );
}

export function shouldInspectRepliedMedia(hadCurrentMedia: boolean, authoredText: string): boolean {
  return !hadCurrentMedia || explicitlyTargetsRepliedMedia(authoredText);
}

/**
 * The only URL fast path allowed before semantic intent evaluation.
 *
 * A bare share (optionally addressed only by @bot and punctuation/emoji) keeps the chat's delegated
 * auto-rehost behavior. Any human words — especially a negation, audit request or question — force
 * the normal Cortex/evaluator path before a downloader can run.
 */
export function isUnambiguousUrlFastPath(
  text: string,
  detectedUrls: readonly URL[],
  botUsername: string,
): boolean {
  if (detectedUrls.length === 0) return false;
  const username = botUsername.replace(/^@/, '');
  const withoutUrls = text.replace(/https?:\/\/[^\s<>()]+/giu, ' ');
  const withoutAddress = withoutUrls.replace(
    new RegExp(`@${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'giu'),
    ' ',
  );
  return withoutAddress.replace(/[\p{P}\p{S}\s]/gu, '').length === 0;
}

function currentMediaUnavailableMarker(kind: IncomingMessage['currentMediaKind']): string {
  return `[CURRENT ${String(kind ?? 'media').toUpperCase()} PRESENT BUT NOT AVAILABLE FOR ANALYSIS]`;
}

function mediaRehostFailureText(
  services: Services,
  result: LinkMediaResult,
  url: string,
  language: string,
): string {
  if (result.reason === 'size_exceeded') {
    return "⚠️ Il video supera il limite massimo di 100MB per l'upload tramite le API di Telegram.";
  }
  const durationVars = durationLimitVars(result);
  if (durationVars) {
    return (
      services.localizer.t('media_rehost_duration_exceeded', durationVars, language) ??
      `Rehost non disponibile: durata ${durationVars['duration']}, limite consentito ${durationVars['limit']}.`
    );
  }
  return services.localizer.t('media_rehost_failed', { url }, language) ?? url;
}

/** Build message-storage metadata from the platform context. */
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
  const { services, env, botUsername } = deps;

  await services.initializeContext(person, context);

  if (!(await services.permissions.checkAll(['allowed_user', 'not_banned'], person, context))) {
    return;
  }

  const started = await services.conversation.isStarted(context.chatId);
  if (!started) return;
  const tracking = await services.conversation.isTrackingEnabled(context.chatId);
  let addressed = !context.isGroup || context.isBotMentioned || context.isReplyToBot;

  if (services.paroliere && message.messageText) {
    const activeParoliere = await services.paroliere.getActiveGame(context.chatId);
    if (activeParoliere) {
      const intent = classifyParoliereIntent(message.messageText, {
        isReplyToBot: context.isReplyToBot,
        addressed,
        botUsername,
      });

      if (intent.type !== 'assistant_message') {
        const player = {
          telegramId: person.telegramId,
          userHandle: person.userHandle,
          name: person.userHandle,
        };
        const prevAllIds = [
          ...(activeParoliere.lastBoardMessageIds ?? []),
          ...(activeParoliere.transientMessageIds ?? []),
        ];
        const prevTransientIds = [...(activeParoliere.transientMessageIds ?? [])];

        const paroliereGuessTracking = (status: string, roundNumber?: number) =>
          status === 'game_won' || status === 'word_hit' || status === 'game_over'
            ? prevAllIds.length > 0
              ? { replaceMessageIds: prevAllIds }
              : {}
            : status === 'invalid'
              ? {
                  ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    services.paroliere!.setTransientMessageIds(
                      context.chatId,
                      activeParoliere.roundNumber,
                      ids,
                    ),
                }
              : roundNumber !== undefined
                ? {
                    ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                    onSentMessageIds: (ids: number[]) =>
                      services.paroliere!.setBoardMessageIds(context.chatId, roundNumber, ids),
                  }
                : {};

        if (intent.type === 'letter_guess') {
          const result = await services.paroliere.guess(context.chatId, player, intent.letter);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...paroliereGuessTracking(result.status, result.game?.roundNumber),
          });
          return;
        }

        if (intent.type === 'word_guess') {
          const result = await services.paroliere.guess(context.chatId, player, intent.word);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...paroliereGuessTracking(result.status, result.game?.roundNumber),
          });
          return;
        }

        if (intent.type === 'request_hint') {
          const willUnlockBoard = activeParoliere.cluesRevealed < activeParoliere.clues.length;
          const hintMsg = await services.paroliere.unlockHint(context.chatId);
          await sendResponse(ctx, {
            text: hintMsg,
            textFormat: 'html',
            ...(willUnlockBoard
              ? {
                  ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    services.paroliere!.setBoardMessageIds(
                      context.chatId,
                      activeParoliere.roundNumber,
                      ids,
                    ),
                }
              : {
                  ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    services.paroliere!.setTransientMessageIds(
                      context.chatId,
                      activeParoliere.roundNumber,
                      ids,
                    ),
                }),
          });
          return;
        }

        if (intent.type === 'request_leaderboard') {
          const lbMsg = await services.paroliere.getLeaderboardText(context.chatId);
          await sendResponse(ctx, { text: lbMsg, textFormat: 'html' });
          return;
        }

        if (intent.type === 'request_stop') {
          const stopMsg = await services.paroliere.stopRound(context.chatId, player);
          await sendResponse(ctx, {
            text: stopMsg,
            textFormat: 'html',
            ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
          });
          return;
        }
      }
    }
  }
  if (services.cruciverba && message.messageText) {
    const activeCruciverba = await services.cruciverba.getActiveGame(context.chatId);
    if (activeCruciverba) {
      const intent = classifyCruciverbaIntent(message.messageText, {
        isReplyToBot: context.isReplyToBot,
        addressed,
        botUsername,
      });

      if (intent.type !== 'assistant_message') {
        const player = {
          telegramId: person.telegramId,
          userHandle: person.userHandle,
          name: person.userHandle,
        };
        const prevAllIds = [
          ...(activeCruciverba.lastBoardMessageIds ?? []),
          ...(activeCruciverba.transientMessageIds ?? []),
        ];
        const prevTransientIds = [...(activeCruciverba.transientMessageIds ?? [])];

        const cruciverbaGuessTracking = (
          hasImage: boolean,
          status: string,
          roundNumber?: number,
        ) =>
          hasImage
            ? status === 'game_won'
              ? prevAllIds.length > 0
                ? { replaceMessageIds: prevAllIds }
                : {}
              : roundNumber !== undefined
                ? {
                    ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                    onSentMessageIds: (ids: number[]) =>
                      services.cruciverba!.setBoardMessageIds(context.chatId, roundNumber, ids),
                  }
                : {}
            : {
                ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                onSentMessageIds: (ids: number[]) =>
                  services.cruciverba!.setTransientMessageIds(
                    context.chatId,
                    activeCruciverba.roundNumber,
                    ids,
                  ),
              };

        if (intent.type === 'slot_guess') {
          const result = await services.cruciverba.guess(
            context.chatId,
            player,
            `${intent.number}${intent.direction ?? ''} ${intent.word}`,
          );
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...(result.imageBuffer ? { imageBuffer: result.imageBuffer } : {}),
            ...cruciverbaGuessTracking(
              Boolean(result.imageBuffer),
              result.status,
              result.game?.roundNumber,
            ),
          });
          return;
        }

        if (intent.type === 'batch_guess') {
          const result = await services.cruciverba.guessBatch(
            context.chatId,
            player,
            intent.guesses,
          );
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...(result.imageBuffer ? { imageBuffer: result.imageBuffer } : {}),
            ...cruciverbaGuessTracking(
              Boolean(result.imageBuffer),
              result.status,
              result.game?.roundNumber,
            ),
          });
          return;
        }

        if (intent.type === 'word_guess') {
          const result = await services.cruciverba.guess(context.chatId, player, intent.word);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...(result.imageBuffer ? { imageBuffer: result.imageBuffer } : {}),
            ...cruciverbaGuessTracking(
              Boolean(result.imageBuffer),
              result.status,
              result.game?.roundNumber,
            ),
          });
          return;
        }

        if (intent.type === 'request_hint') {
          const slotArg =
            intent.number !== undefined && intent.direction
              ? `${intent.number}${intent.direction}`
              : undefined;
          const hint = await services.cruciverba.revealHint(context.chatId, slotArg);
          await sendResponse(ctx, {
            text: hint.text,
            textFormat: 'html',
            ...(hint.imageBuffer ? { imageBuffer: hint.imageBuffer } : {}),
            ...(hint.imageBuffer && hint.roundNumber !== undefined
              ? {
                  ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    services.cruciverba!.setBoardMessageIds(context.chatId, hint.roundNumber!, ids),
                }
              : {}),
          });
          return;
        }

        if (intent.type === 'request_grid') {
          const status = await services.cruciverba.renderStatus(context.chatId);
          await sendResponse(ctx, {
            text: status.text,
            textFormat: 'html',
            ...(status.imageBuffer ? { imageBuffer: status.imageBuffer } : {}),
            ...(status.imageBuffer && status.roundNumber !== undefined
              ? {
                  ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    services.cruciverba!.setBoardMessageIds(
                      context.chatId,
                      status.roundNumber!,
                      ids,
                    ),
                }
              : {}),
          });
          return;
        }

        if (intent.type === 'request_leaderboard') {
          const lb = await services.cruciverba.getLeaderboardText(context.chatId);
          await sendResponse(ctx, { text: lb, textFormat: 'html' });
          return;
        }

        if (intent.type === 'request_stop') {
          const stopped = await services.cruciverba.stopRound(context.chatId, player);
          await sendResponse(ctx, {
            text: stopped.text,
            textFormat: 'html',
            ...(stopped.imageBuffer ? { imageBuffer: stopped.imageBuffer } : {}),
            ...(stopped.imageBuffer && prevAllIds.length > 0
              ? { replaceMessageIds: prevAllIds }
              : {}),
          });
          return;
        }
      }
    }
  }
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

  // terms gate
  if (await services.terms.hasDeclined(person.userHandle)) return;
  if (!(await services.terms.hasAccepted(person.userHandle))) {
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

  const [history, mode, recentGlobalReplies, recentPersonalReplies] = await Promise.all([
    services.conversation.getRecent(context.chatId, undefined, context.threadId ?? null),
    services.modes.getActive(context.chatId),
    services.storage.botReplies.getRecent(context.chatId, 10),
    services.storage.botReplies.getRecentFor(context.chatId, person.userHandle, 8),
  ]);
  const recentReplies = [...recentPersonalReplies, ...recentGlobalReplies]
    .filter(
      (reply, index, all) =>
        all.findIndex(
          (candidate) =>
            (reply._id && candidate._id === reply._id) ||
            (candidate.messageId === reply.messageId &&
              candidate.createdAt.getTime() === reply.createdAt.getTime()),
        ) === index,
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 14);
  const modeName = mode?.name ?? 'Default';
  const modeDescription = mode?.description ?? 'Natural group participant.';

  // Textual feedback must affect the VERY NEXT response, not a scheduler pass 90 seconds later.
  // We score only an exact reply to a known bot message, so random "basta" in group chatter cannot
  // train unrelated output. The background job remains as durability/backfill for missed updates.
  if (context.repliedToMessageId !== undefined && message.messageText?.trim()) {
    const targetReply = recentReplies.find(
      (reply) =>
        reply.messageId === context.repliedToMessageId ||
        reply.messageIds?.includes(context.repliedToMessageId as number),
    );
    if (targetReply) {
      const feedback = inferTextFeedback([message.messageText]);
      if (feedback.score !== 0) {
        targetReply.feedbackScore = feedback.score;
        targetReply.feedbackReasons = feedback.reasons;
        if (targetReply._id) {
          await services.storage.botReplies
            .setFeedback(targetReply._id, feedback.score, feedback.reasons)
            .catch((err) => log.debug({ err }, 'immediate textual feedback persistence failed'));
        }
        if (feedback.score < 0) {
          await Promise.all(
            targetReply.usedMemoryIds.map((memoryId) =>
              services.lore.adjustSalience(memoryId, -0.1, false).catch(() => undefined),
            ),
          );
        }
        log.info(
          {
            chatId: context.chatId,
            botMessageId: context.repliedToMessageId,
            score: feedback.score,
            reasons: feedback.reasons,
          },
          'immediate textual feedback applied',
        );
      }
    }
  }
  const recentNegativeFeedback = recentReplies.some((r) => (r.feedbackScore ?? 0) < 0);

  const language = await services.getLanguage(context.chatId);

  // Transcribe CURRENT voice/audio/video first and retain explicit provenance in the semantic text.
  // A current video replying to an older bot voice must never silently become "the replied audio".
  const authoredTextBeforeMedia = message.messageText;
  const hadCurrentMedia = message.currentMediaKind !== undefined;
  const hadCurrentAudio = Boolean(message.audioBuffer);
  const wasVoice = hadCurrentAudio;
  let currentMediaTranscript = false;
  if (hadCurrentAudio && services.stt.enabled && message.audioBuffer) {
    const spoken = await services.media.transcribeVoice(
      message.audioBuffer,
      message.audioMime ?? 'audio/ogg',
      { language },
    );
    if (spoken) {
      message.messageText = `${message.messageText ? `${message.messageText}\n` : ''}[CURRENT ${String(message.currentMediaKind ?? 'MEDIA').toUpperCase()} TRANSCRIPT]: ${spoken}`;
      currentMediaTranscript = true;
      log.info(
        { chatId: context.chatId, chars: spoken.length, mediaKind: message.currentMediaKind },
        'current media transcribed',
      );
    } else {
      log.info(
        { chatId: context.chatId, mediaKind: message.currentMediaKind },
        'current media transcription empty (muted / no speech / failed)',
      );
    }
    message.audioBuffer = undefined; // avoid re-transcription downstream
  }

  const currentMediaHasUsableVisual = Boolean(message.imageBuffer || message.videoBuffer);
  if (hadCurrentMedia && !currentMediaTranscript && !currentMediaHasUsableVisual) {
    message.messageText = `${message.messageText ? `${message.messageText}\n` : ''}${currentMediaUnavailableMarker(message.currentMediaKind)}`;
  }

  // Replied media is SECONDARY context. Automatically inspect it only when there is no current media,
  // or when the user's authored text explicitly asks about the replied media. This prevents an old
  // bot voice/video from hijacking a new attachment's topic when both exist in one Telegram update.
  const repliedMedia = message.repliedAudioBuffer ?? message.repliedVideoBuffer;
  const mayUseRepliedMedia = shouldInspectRepliedMedia(hadCurrentMedia, authoredTextBeforeMedia);
  if (repliedMedia && services.stt.enabled && mayUseRepliedMedia) {
    const spoken = await services.media.transcribeVoice(
      repliedMedia,
      message.repliedAudioMime ?? 'video/mp4',
      { language },
    );
    if (spoken) {
      message.messageText = `${message.messageText ? `${message.messageText}\n` : ''}[REPLIED MEDIA TRANSCRIPT — SECONDARY CONTEXT]: ${spoken}`;
      log.info({ chatId: context.chatId, chars: spoken.length }, 'replied media transcribed');
    } else {
      log.info({ chatId: context.chatId }, 'replied media transcription empty (muted / no speech)');
    }
    message.repliedAudioBuffer = undefined; // consumed (keep repliedVideoBuffer for a referenced visual)
  } else if (repliedMedia && hadCurrentMedia) {
    log.info(
      { chatId: context.chatId, currentMediaKind: message.currentMediaKind },
      'replied media ignored because current media owns the turn',
    );
  }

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
    if (services.companionWork.canDefer(input)) {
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
        const notice =
          "⚠️ Il video supera il limite massimo di 100MB per l'upload tramite le API di Telegram.";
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

  // usage pre-check
  if (
    !(await services.usage.isUnderLimit(
      person.userHandle,
      message.messageText,
      Boolean(message.imageBuffer),
      Boolean(message.audioBuffer),
    ))
  ) {
    const limit = await services.usage.getLimit(person.userHandle);
    const localized = await localizeResponse(services, context.chatId, {
      text: 'usage_limit_exceeded',
      vars: { user_handle: person.userHandle, usage_limit: limit },
    });
    await sendResponse(ctx, localized);
    return;
  }

  const quota = bypassGroupPlan
    ? { allowed: true, tokenReservation: 0 }
    : await services.quota.admitConversation({
        chatId: context.chatId,
        telegramId: person.telegramId,
        passive: !addressed,
      });
  if (!quota.allowed) {
    if (addressed) {
      const localized = await localizeResponse(services, context.chatId, {
        text: 'group_quota_exceeded',
        vars: { reason: quota.reason ?? 'limit', retry_after: quota.retryAfterSeconds ?? 0 },
      });
      await sendResponse(ctx, localized);
    }
    return;
  }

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
    const outcome = await services.reply.generateReply({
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
      if (!bypassGroupPlan) {
        await services.quota.recordLlmTokens(
          context.chatId,
          outcome.usage.inputTokens + outcome.usage.outputTokens,
          quota.tokenReservation ?? 0,
        );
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
    const botMessageIds: number[] = [];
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
          tail: finalText.replace(/\s+/g, ' ').trim().slice(-180),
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
    const hasExplicitImageArtifact = Boolean(
      outcome.imageBuffer ||
      outcome.imageUrl ||
      outcome.generatedArtifacts?.some((artifact) => artifact.kind === 'image'),
    );
    const suppressContradictoryRefusal = hasExplicitArtifact && isRefusal(finalText);
    const suppressImageFillerText = hasExplicitImageArtifact;
    const textToSend = suppressContradictoryRefusal || suppressImageFillerText ? '' : finalText;
    if (suppressContradictoryRefusal) {
      log.warn(
        { chatId: context.chatId, messageId: context.messageId, finalText },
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
        if (ogg) {
          const sent = await ctx.replyWithVoice(new InputFile(ogg), replyOpts);
          rememberBotMessage(sent.message_id);
          voiceSent = true;
        }
      }
      if (!voiceSent) {
        const chunks = splitTelegramMarkdown(textToSend);
        let entityKeyboard = buildEntityLinkKeyboard(outcome.providerBundle.sources, textToSend);
        const repliedText =
          ctx.message?.reply_to_message && 'text' in ctx.message.reply_to_message
            ? ctx.message.reply_to_message.text
            : undefined;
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
          const sent = await ctx.reply(rendered.text, options).catch(async (err) => {
            log.warn({ err, chatId: context.chatId, index }, 'formatted text send failed');
            if (index === 0 && isTelegramReplyTargetMissingError(err)) {
              log.warn(
                { chatId: context.chatId, inputMessageId: context.messageId },
                'reply target disappeared; sending generated text without reply_parameters',
              );
              return ctx
                .reply(rendered.text, {
                  parse_mode: rendered.parseMode,
                  ...(isLast && entityKeyboard ? { reply_markup: entityKeyboard } : {}),
                })
                .catch(() =>
                  ctx.reply(telegramPlainText(chunk, 'markdown'), {
                    ...(isLast && entityKeyboard ? { reply_markup: entityKeyboard } : {}),
                  }),
                );
            }
            return ctx.reply(telegramPlainText(chunk, 'markdown'), {
              ...(index === 0 ? replyOpts : {}),
              ...(isLast && entityKeyboard ? { reply_markup: entityKeyboard } : {}),
            });
          });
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
      const sent = await ctx
        .replyWithVoice(new InputFile(outcome.music.ogg), {
          ...musicReplyOpts,
          caption: captionHead + captionTail,
          parse_mode: 'HTML',
        })
        .catch((err) => {
          log.warn({ err }, 'music voice send failed');
          return null;
        });
      if (sent) rememberBotMessage(sent.message_id);
    }
    const alreadyRehosted =
      outcome.linkMediaUrl !== undefined &&
      (initialLinkMedia?.handledUrls ?? []).some((url) => sameUrl(url, outcome.linkMediaUrl!));
    const alreadyAttempted =
      outcome.linkMediaUrl !== undefined &&
      (initialLinkMedia?.attemptedUrls ?? []).some((url) => sameUrl(url, outcome.linkMediaUrl!));
    if (outcome.linkMediaUrl && !alreadyAttempted) {
      const sent = await services.linkMedia.rehostUrl({
        ctx,
        context,
        url: outcome.linkMediaUrl,
        addressed: true,
        quotaBypass: bypassGroupPlan,
      });
      for (const messageId of sent.messageIds ?? []) rememberBotMessage(messageId);
      if (!sent.handled) {
        const fallback = await ctx.reply(
          mediaRehostFailureText(services, sent, outcome.linkMediaUrl, language),
          replyOpts,
        );
        rememberBotMessage(fallback.message_id);
      }
    } else if (
      outcome.linkMediaUrl &&
      alreadyAttempted &&
      !alreadyRehosted &&
      initialFailureNoticeMessageId === undefined
    ) {
      const fallback = await ctx.reply(
        mediaRehostFailureText(
          services,
          initialLinkMedia ?? { handled: false },
          outcome.linkMediaUrl,
          language,
        ),
        replyOpts,
      );
      rememberBotMessage(fallback.message_id);
    }
    if (outcome.audioBuffer && !hasGeneratedArtifacts) {
      const sent = await ctx
        .replyWithVoice(new InputFile(outcome.audioBuffer), replyOpts)
        .catch((err) => {
          log.warn({ err }, 'generated voice send failed');
          return null;
        });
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
      const sent = await ctx.replyWithPhoto(photo, imageOptions).catch((err) => {
        log.warn({ err }, 'image send failed');
        return null;
      });
      if (sent) rememberBotMessage(sent.message_id);
      if (imageProgressReporter) {
        await (imageProgressReporter as ImageProgressReporter).delete().catch(() => undefined);
      }
    }
    if (outcome.videoBuffer && !hasGeneratedArtifacts) {
      // supports_streaming + poster => inline autoplaying clip instead of a downloadable file
      const meta = outcome.videoMeta ?? {};
      const sent = await ctx
        .replyWithVideo(new InputFile(outcome.videoBuffer), {
          supports_streaming: true,
          ...(outcome.videoSpoiler ? { has_spoiler: true } : {}),
          ...(typeof meta.width === 'number' ? { width: meta.width } : {}),
          ...(typeof meta.height === 'number' ? { height: meta.height } : {}),
          ...(typeof meta.duration === 'number' ? { duration: meta.duration } : {}),
          ...(meta.thumbnail ? { thumbnail: new InputFile(meta.thumbnail) } : {}),
        })
        .catch((err) => {
          log.warn({ err }, 'generated video send failed');
          return null;
        });
      if (sent) rememberBotMessage(sent.message_id);
    }
    for (const artifact of outcome.generatedArtifacts ?? []) {
      if (artifact.kind === 'link_media' || artifact.kind === 'anime_archive') continue;
      const sent =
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
                );
      rememberBotMessage(sent.message_id);
    }
    if (imageProgressReporter) {
      await (imageProgressReporter as ImageProgressReporter).delete().catch(() => undefined);
    }
    if (outcome.companionTaskId && services.companionWork) {
      for (const [index, messageId] of botMessageIds.entries()) {
        if (index === 0 && outcome.styleVariant === 'companion:queued') {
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
    await services.conversation.addUserMessage(
      context.chatId,
      person.userHandle,
      outcome.transcribedUserMessage,
      metaOf(person, context),
    );
    await services.conversation.addBotMessage(
      context.chatId,
      {
        messageText: finalText || null,
        timestamp: message.timestamp,
        imageDescription: outcome.imageUrl || outcome.imageBuffer ? 'generated image' : null,
        voiceDescription: outcome.music
          ? outcome.music.title
          : outcome.linkMediaUrl
            ? 'downloaded media'
            : outcome.audioBuffer
              ? 'voice note'
              : null,
      },
      {
        telegramTopicId: context.threadId ?? null,
        ...(botMessageId !== undefined ? { messageId: botMessageId } : {}),
      },
    );

    // record usage
    const points =
      outcome.usage.inputTokens + outcome.usage.outputTokens + outcome.imageCalls * 100;
    await services.usage.record({
      handle: person.userHandle,
      chatId: context.chatId,
      provider: services.llm.name,
      model: outcome.model,
      inputTokens: outcome.usage.inputTokens,
      outputTokens: outcome.usage.outputTokens,
      estimatedTokens: outcome.usage.estimated
        ? outcome.usage.inputTokens + outcome.usage.outputTokens
        : 0,
      imageCalls: outcome.imageCalls,
      transcriptionCalls: outcome.transcriptionCalls,
      visionCalls: outcome.visionCalls,
      points,
      costEstimate: 0,
    });
    if (!bypassGroupPlan) {
      await services.quota.recordLlmTokens(
        context.chatId,
        outcome.usage.inputTokens + outcome.usage.outputTokens,
        quota.tokenReservation ?? 0,
      );
    }

    // record bot reply (repetition guard + feedback) + brain debug + memory usage
    const reply: import('../../brain/types.js').BotReplyRecord = {
      chatId: context.chatId,
      recipientHandle: person.userHandle,
      text: finalText,
      normalizedText: finalText.toLowerCase().replace(/\s+/g, ' ').trim(),
      fingerprint: fingerprint(finalText),
      createdAt: new Date(),
      styleVariant: outcome.styleVariant,
      ...(outcome.plan.comedyStrategy ? { comedyStrategy: outcome.plan.comedyStrategy } : {}),
      jokePremises: extractJokePremises(finalText),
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
          finalText,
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

function sameUrl(left: string, right: string): boolean {
  const a = mediaUrlKey(left);
  const b = mediaUrlKey(right);
  return a && b ? a === b : left === right;
}

async function handleAnimeArchiveInteraction(
  ctx: GrammyContext,
  person: Person,
  context: ChatContext,
  text: string,
  input: {
    services: Services;
    archiveMatches: ReturnType<Services['animeArchive']['classifyText']>;
    quotaBypass: boolean;
  },
): Promise<boolean> {
  const { services } = input;
  const decision = parseAnimeArchiveConfirmationDecision(text);
  if (decision) {
    const result = await services.animeArchive.confirmText({
      text,
      actorTelegramId: person.telegramId,
      chatId: context.chatId,
      threadId: context.threadId,
      replyToMessageId: context.repliedToMessageId,
      isAdmin: services.isAnimeArchiveAdmin(person, context),
      quotaBypass: input.quotaBypass,
      deferKick: true,
      signal: AbortSignal.timeout(20_000),
    });
    // A casual "sì" with no pending prompt remains ordinary conversation.
    if (result.status === 'rejected' && result.reason === 'not_found') return false;
    try {
      const consumedOffer =
        result.status === 'cancelled'
          ? result.offer
          : result.status === 'queued'
            ? result.offer
            : undefined;
      const confirmationMessageId = consumedOffer?.confirmationMessageId;
      if (confirmationMessageId) {
        // Keep the consumed prompt as a visible audit trail, exactly like a button confirmation.
        // Only retire its keyboard so the same action cannot be clicked again.
        await ctx.api
          .editMessageReplyMarkup(context.chatId, confirmationMessageId, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => undefined);
      }
      await sendArchiveResult(ctx, services, result);
    } finally {
      if (result.status === 'queued') {
        services.animeArchive.kickWorker();
      }
    }
    return true;
  }

  if (input.archiveMatches.length > 0) {
    for (const match of input.archiveMatches) {
      const result = await services.animeArchive.prepareUrl({
        url: match.url,
        chatId: context.chatId,
        threadId: context.threadId,
        replyToMessageId: context.messageId,
        requesterTelegramId: person.telegramId,
        isAdmin: services.isAnimeArchiveAdmin(person, context),
        quotaBypass: input.quotaBypass,
        signal: AbortSignal.timeout(20_000),
      });
      await sendArchiveResult(ctx, services, result);
    }
    return true;
  }

  return false;
}

async function sendArchiveResult(
  ctx: GrammyContext,
  services: Services,
  result: AnimeArchivePreparationResult | AnimeArchiveConfirmationResult,
): Promise<number[]> {
  const response = archiveResultResponse(result);
  if (result.status !== 'confirmation_required') {
    const sent = await sendResponse(
      ctx,
      await localizeResponse(services, ctx.chat?.id ?? 0, response),
    );
    if (sent && result.status === 'search_results') {
      await services.animeArchive
        .attachSearchResultMessage(result.session.id, sent.message_id)
        .catch((err) => log.warn({ err }, 'anime archive search result attach failed'));
    }
    const pendingCount =
      result.status === 'queued'
        ? result.job.episodes.filter((ep) => ep.status !== 'done').length
        : 0;
    const allCached =
      result.status === 'queued' && (result.reusableCount ?? 0) >= pendingCount && pendingCount > 0;
    if (ctx.chat?.id && result.status === 'queued' && !allCached) {
      void services.quota
        ?.getMediaQuotaStatus?.(ctx.chat.id)
        ?.then((mediaQuota) => {
          if (mediaQuota?.nearLimit) {
            const quotaAlert = `⚠️ *Attenzione quota rehost:* Posso rehostare al massimo altri ${mediaQuota.remainingCount} video o ${mediaQuota.remainingMb}MB oggi, poi dovrai attendere domani per il reset della quota Telegram API.`;
            void ctx.reply(quotaAlert, { parse_mode: 'Markdown' }).catch(() => undefined);
          }
        })
        ?.catch(() => undefined);
    }
    return sent ? [sent.message_id] : [];
  }

  const previousMessageId = result.offer.confirmationMessageId;
  let sent: Awaited<ReturnType<typeof sendResponse>>;
  try {
    sent = await sendResponse(ctx, await localizeResponse(services, ctx.chat?.id ?? 0, response));
  } catch (error) {
    if (previousMessageId === null) {
      await services.animeArchive.invalidateOffer(result.offer.id).catch(() => undefined);
    }
    throw error;
  }
  if (!sent) {
    if (previousMessageId === null) {
      await services.animeArchive.invalidateOffer(result.offer.id).catch(() => undefined);
    }
    throw new Error('Anime archive confirmation prompt was not delivered');
  }
  const attachment = await services.animeArchive
    .replaceConfirmationMessage(result.offer.id, sent.message_id)
    .catch((err) => {
      log.warn({ err }, 'anime archive confirmation message attach failed');
      return null;
    });
  if (!attachment) {
    await ctx.api.deleteMessage(ctx.chat?.id ?? 0, sent.message_id).catch(() => undefined);
    if (previousMessageId === null) {
      await services.animeArchive.invalidateOffer(result.offer.id).catch(() => undefined);
    }
    throw new Error('Anime archive confirmation prompt could not be attached');
  }
  if (attachment.replacedMessageId !== null && attachment.replacedMessageId !== sent.message_id) {
    await ctx.api
      .deleteMessage(ctx.chat?.id ?? 0, attachment.replacedMessageId)
      .catch(() => undefined);
  }
  return [sent.message_id];
}

export function archiveResultResponse(
  result: AnimeArchivePreparationResult | AnimeArchiveConfirmationResult,
): CommandResponse {
  if (result.status === 'search_results') {
    const source = animeArchiveSourceLabel(result.session.source);
    const exactEnough = result.results.some((item) => item.matchScore >= 0.88);
    const intro = exactEnough
      ? `Ho trovato questi titoli su ${source}:`
      : `Non vedo un titolo che copra tutti i criteri alla lettera su ${source}; questi sono i più vicini trovati:`;
    const rows = result.results.map((item, index) => {
      const episodeCount = item.episodeCount ? ` · ${item.episodeCount} ep.` : '';
      const status = item.status === 'unknown' ? '' : ` · ${item.status}`;
      const genres = item.genres.length ? ` · ${item.genres.slice(0, 4).join(', ')}` : '';
      return `${index + 1}. ${item.title}${episodeCount}${status}${genres}`;
    });
    return {
      rawText: [
        intro,
        ...rows,
        '',
        'Ho tenuto i riferimenti canonici di questa ricerca: puoi dirmi direttamente “passami <titolo> ep 2” e userò questa shortlist invece di rifare una ricerca ambigua.',
      ].join('\n'),
      textFormat: 'plain',
    };
  }
  if (result.status === 'queued') {
    const source = animeArchiveSourceLabel(result.job.source);
    const episode = result.job.episodes[0]?.number;
    const target =
      result.job.episodes.length === 1 && episode !== undefined
        ? `${result.job.series.title} — episodio ${episode}`
        : `${result.job.series.title} — ${result.job.episodes.length} episodi`;
    const reusable = result.reusableCount ?? 0;
    const pendingCount = result.job.episodes.filter((ep) => ep.status !== 'done').length;
    const reuseNote =
      reusable > 0 && pendingCount > 0
        ? reusable >= pendingCount
          ? '\n♻️ Già pronto su Telegram: lo invio subito senza riscaricare né consumare quota.'
          : `\n♻️ ${reusable}/${pendingCount} episodi già pronti su Telegram senza riscaricare né consumare quota.`
        : '';
    return {
      rawText:
        result.created || result.changed
          ? `Trovato su ${source}: ${target}.\n${
              result.job.episodes.length === 1
                ? 'Episodio in coda. Te lo mando qui appena è pronto.'
                : 'Serie in coda, rigorosamente un episodio alla volta.'
            }${reuseNote}`
          : `Trovato su ${source}: ${target}.\nQuesta richiesta è già stata presa in carico.`,
      textFormat: 'plain',
    };
  }
  if (result.status === 'confirmation_required') {
    const source = animeArchiveSourceLabel(result.series.source);
    const availableCount = result.series.episodes.length;
    const found = result.episode
      ? `${result.series.title} — episodio ${result.episode.number}`
      : `${result.series.title} — ${availableCount} ${availableCount === 1 ? 'episodio attualmente disponibile' : 'episodi attualmente disponibili'}`;
    const reusable = result.reusableCount ?? 0;
    const totalTarget = result.episode ? 1 : availableCount;
    const reuseNote =
      reusable > 0 && totalTarget > 0
        ? totalTarget === 1
          ? '\n♻️ Già presente su Telegram: se confermi lo condivido subito senza riscaricare né consumare quota.'
          : reusable >= totalTarget
            ? `\n♻️ Tutti i ${totalTarget} episodi sono già pronti su Telegram: verranno condivisi senza riscaricare né consumare quota.`
            : `\n♻️ ${reusable}/${totalTarget} episodi sono già pronti su Telegram (senza riscaricare né consumare quota).`
        : '';
    return {
      rawText: `Trovato su ${source}: ${found}.\n${
        result.episode
          ? 'Vuoi che te lo scarichi e rehosti qui?'
          : `Vuoi accodare ${availableCount === 1 ? 'questo episodio' : `questi ${availableCount} episodi`} su Telegram?`
      }${reuseNote}`,
      textFormat: 'plain',
      keyboard: result.keyboard,
    };
  }
  if (result.status === 'cancelled') {
    return { rawText: 'Va bene, richiesta annullata.', textFormat: 'plain' };
  }
  return {
    rawText: archiveRejectText(
      result.reason,
      'candidates' in result ? result.candidates : undefined,
    ),
    textFormat: 'plain',
  };
}

function archiveRejectText(
  reason: AnimeArchiveServiceRejectReason,
  candidates?: readonly AnimeArchiveAvailabilityCandidate[],
): string {
  switch (reason) {
    case 'admin_required':
      return 'L’archivio multiplo degli episodi disponibili può essere avviato solo da un vero amministratore.';
    case 'bulk_disabled':
      return 'L’archivio delle serie complete è disabilitato.';
    case 'nsfw_disabled':
      return 'Questa sorgente è bloccata dalla policy NSFW del media layer.';
    case 'quota_denied':
      return 'La quota media della chat è esaurita; riprova più tardi.';
    case 'source_unavailable':
    case 'no_episodes':
      return 'La sorgente non espone episodi utilizzabili in questo momento.';
    case 'not_found':
      return 'Quell’episodio non è ancora disponibile su AnimeUnity o HentaiSaturn.';
    case 'ambiguous': {
      if (candidates && candidates.length > 0) {
        const uniqueTitles = [...new Set(candidates.map((c) => c.result.title))].slice(0, 6);
        return [
          'Ho trovato più edizioni compatibili:',
          ...uniqueTitles.map((title) => `• ${title}`),
          '',
          'Indica quale preferisci (es. "doppiata" o "sub") oppure specifica il titolo con più precisione.',
        ].join('\n');
      }
      return 'Ho trovato più edizioni compatibili: indica il titolo o l’episodio con più precisione.';
    }
    case 'ambiguous_confirmation':
      return 'Ci sono più conferme aperte: rispondi direttamente al messaggio giusto.';
    case 'expired':
      return 'Questa conferma è scaduta.';
    case 'already_consumed':
      return 'Questa conferma è già stata usata.';
    case 'disabled':
      return 'L’archivio anime non è disponibile in questo momento.';
    default:
      return 'Richiesta di archivio non valida per questo utente, chat o argomento.';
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
