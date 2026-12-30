import type { Context as GrammyContext } from 'grammy';
import type { ChatContext, IncomingMessage, Person } from '../../domain/types.js';
import type { Services } from '../../services/index.js';
import type { Env } from '../../config/env.js';
import { inRollout } from '../../config/rollout.js';
import { mediaCostFlags, type TurnBudget } from '../turnBudget.js';
import { sendResponse, localizeResponse } from '../render.js';
import {
  directSpeechRequest,
  loadTurnMedia,
  processTurnSpeech,
  speechStillAllowed,
} from '../speech.js';
import { prepareSpeech } from '../speechJobs.js';
import { currentMediaUnavailableMarker, shouldInspectRepliedMedia } from './mediaRouting.js';

export interface IncomingMediaTurn {
  ctx: GrammyContext;
  context: ChatContext;
  person: Person;
  services: Services;
  env: Env;
  message: IncomingMessage;
  meter: Pick<TurnBudget, 'admit'>;
  addressed: boolean;
  bypassGroupPlan: boolean;
}

export interface PreparedMedia {
  language: string;
  wasVoice: boolean;
  authoredTextBeforeMedia: string;
}

/** Populate the shared message after admission. Null stops the turn after denial or direct delivery. */
export async function prepareIncomingMedia({
  ctx,
  context,
  person,
  services,
  env,
  message,
  meter,
  addressed,
  bypassGroupPlan,
}: IncomingMediaTurn): Promise<PreparedMedia | null> {
  const speechAvailable = inRollout(env, context.chatId, 'speech');
  if (addressed && mediaCostFlags(message).some(Boolean)) {
    const hasSpeechSource = [message.currentMediaKind, message.repliedMediaKind].some(
      (kind) => kind && ['voice', 'audio', 'video', 'video_note'].includes(kind),
    );
    if (
      !speechAvailable &&
      hasSpeechSource &&
      (directSpeechRequest(message.messageText) ||
        (!message.messageText && ['voice', 'audio'].includes(message.currentMediaKind ?? '')))
    ) {
      await ctx.reply('Trascrizione temporaneamente non disponibile in questa chat.');
      return null;
    }
    if (!(await meter.admit(true, bypassGroupPlan))) return null;
    if (
      ctx.message &&
      !message.audioBuffer &&
      !message.imageBuffer &&
      !message.videoBuffer &&
      !message.repliedAudioBuffer &&
      !message.repliedImageBuffer &&
      !message.repliedVideoBuffer &&
      !message.attachments?.length
    ) {
      const request = directSpeechRequest(message.messageText);
      if (request && hasSpeechSource) {
        const deferred = await prepareSpeech(ctx, { message, person, context, services }, request);
        if (deferred) {
          await sendResponse(ctx, await localizeResponse(services, context.chatId, deferred));
          return null;
        }
      } else {
        const denied = await loadTurnMedia(
          ctx,
          { message, person, context, services },
          {
            image: true,
            voice: speechAvailable && services.stt.enabled,
            documents: true,
            skipReplyMedia: !shouldInspectRepliedMedia(
              Boolean(message.currentMediaKind),
              message.messageText,
            ),
          },
        );
        if (denied) {
          await sendResponse(ctx, await localizeResponse(services, context.chatId, denied));
          return null;
        }
      }
    }
  }

  const language = await services.getLanguage(context.chatId);

  // Keep the sender's typed instructions independent of current and quoted speech evidence.
  const authoredTextBeforeMedia = message.messageText;
  const wasVoice = message.currentMediaKind === 'voice';
  if (addressed && speechAvailable) {
    const directSpeech = await processTurnSpeech(
      { message, context, services, person },
      language,
      shouldInspectRepliedMedia(Boolean(message.currentMediaKind), authoredTextBeforeMedia),
    );
    // The local provider owns each admitted source exactly once. Video remains available for vision.
    message.audioBuffer = undefined;
    message.repliedAudioBuffer = undefined;
    if (directSpeech) {
      const localized = await localizeResponse(services, context.chatId, directSpeech);
      if (await speechStillAllowed({ message, context, services, person }))
        await sendResponse(ctx, localized);
      return null;
    }
  }
  if (
    message.currentMediaKind &&
    !message.imageBuffer &&
    !message.videoBuffer &&
    !message.attachments?.some((item) => item.source === 'current') &&
    !message.speechSegments?.some((part) => part.source === 'current')
  ) {
    message.messageText = [
      authoredTextBeforeMedia,
      currentMediaUnavailableMarker(message.currentMediaKind),
    ]
      .filter(Boolean)
      .join('\n');
  }

  return { language, authoredTextBeforeMedia, wasVoice };
}
