import { parseSpeechArgs, speechCommandResponse } from '../../speech.js';
import type { CommandResponse } from '../../../domain/types.js';
import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';

/**
 * /voice - turn a message into a voice note.
 *   - as a reply to a message: voices THAT message's text.
 *   - alone: voices the most recent message in the chat.
 */
export const voiceCommand: CommandSpec = {
  command: 'voice',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  quotaConversation: true,
  async handle({ services, context }) {
    if (context.replyExcluded) return { text: 'voice_excluded' };
    if (!services.tts.enabled) return { text: 'voice_unavailable' };

    // Telegram already includes replied text/captions in the update. Prefer it so /voice works
    // even when conversation tracking was disabled and the replied message is absent from Mongo.
    let sourceId = context.repliedToMessageId;
    let text = context.repliedToText?.trim();
    if (!text) {
      const source =
        context.repliedToMessageId !== undefined
          ? await services.storage.messages.findByMessageId(
              context.chatId,
              context.repliedToMessageId,
              context.threadId ?? null,
            )
          : await services.storage.messages.getLatest(context.chatId, context.threadId ?? null);
      sourceId ??= source?.messageId ?? undefined;
      text = source?.message.messageText?.trim();
    }
    if (!text) return { text: 'voice_none' };
    if (services.tts.requiresAssembly?.(text)) return { text: 'voice_requires_assembly' };

    const language = await services.getLanguage(context.chatId);
    // The source may have been erased while looking up history or synthesizing a long note.
    const privacy = services.storage?.memoryPrivacy;
    const excluded = async () =>
      sourceId !== undefined &&
      privacy &&
      !(await privacy.allowsSources(context.chatId, [sourceId]));
    if (await excluded()) return { text: 'voice_excluded' };
    const ogg = await services.tts.synth(text, language);
    if (await excluded()) return { text: 'voice_excluded' };
    if (!ogg) return { text: 'voice_failed' };
    const resp: CommandResponse = { audioBuffer: ogg };
    return resp;
  },
};

export const transcribeCommand: CommandSpec = {
  command: 'trascrivi',
  aliases: ['stt', 'transcribe'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  quotaConversation: true,
  async handle(input) {
    const request = parseSpeechArgs(input.args);
    if (!request) return { text: 'stt_usage' };
    return speechCommandResponse(
      input,
      request,
      await input.services.getLanguage(input.context.chatId),
    );
  },
};
