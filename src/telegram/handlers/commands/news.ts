import type { CommandResponse } from '../../../domain/types.js';
import { escapeHtml } from '../../../utils/text.js';
import type { CommandSpec, HandlerInput } from '../types.js';
import { Priority } from '../types.js';

async function digest({
  services,
  context,
  person,
}: HandlerInput): Promise<CommandResponse | null> {
  if (!context.isGroup)
    return { rawText: 'Usa /news novità nel gruppo o nel topic da consultare.' };
  if (context.withoutHistory) return { text: 'session_blocked' };
  const { chatId, threadId } = context;
  const { terms, autopostHistory } = services.storage;
  const revision = await terms.revision(person.telegramId);
  if (revision === null) return null;
  const page = await autopostHistory.newsSinceVisit(
    chatId,
    threadId ?? null,
    person.telegramId,
    revision,
  );
  const group = /^-100(\d+)$/.exec(String(chatId))?.[1];
  const heading = page.firstVisit
    ? 'Ultime notizie pubblicate qui'
    : 'Novità dalla tua ultima consultazione';
  const lines = page.items.map(({ title, messageId }) => {
    const text = escapeHtml(title);
    if (!group) return '• ' + text + ' (#' + messageId + ')';
    const url = ['https://t.me/c', group, threadId, messageId].filter(Boolean).join('/');
    return '• <a href="' + url + '">' + text + '</a>';
  });
  if (!lines.length)
    lines.push(
      page.firstVisit
        ? 'Non ho ancora pubblicazioni confermate per questa conversazione.'
        : 'Nessuna nuova pubblicazione.',
    );
  if (page.more) lines.push('Continua con /news novità.');
  return {
    rawText: ['<b>' + heading + '</b>', ...lines].join('\n'),
    textFormat: 'html',
    onSentMessageIds: (ids) => {
      if (ids.some((id) => id > 0)) page.acknowledge();
    },
  };
}

/**
 * /news (alias /nuovo) - force a NEWS take NOW: the bot's in-character take on a current event
 * (pulled from RSS) with the source link. Explicit /news always returns news, never a waifu image.
 */
export const newsCommand: CommandSpec = {
  command: 'news',
  aliases: ['nuovo'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  quotaConversation: true,
  async handle(input: HandlerInput): Promise<CommandResponse | null> {
    const { services, context, args = [] } = input;
    if (['novità', 'novita'].includes(args[0]?.normalize('NFC').toLowerCase() ?? '')) {
      return digest(input);
    }
    if (!services.autonomousPoster.enabled) return { text: 'news_unavailable' };
    const language = await services.getLanguage(context.chatId);
    const post = await services.autonomousPoster.compose(language, 'news', {
      chatId: context.chatId,
      chatName: context.chatName,
    });
    if (!post || post.imageBuffer) return { text: 'news_unavailable' };
    if (['anteprima', 'preview'].includes(args[0]?.toLowerCase() ?? '')) {
      await post.delivery?.release(false);
      return {
        rawText: 'Anteprima · articolo ancora disponibile per il gruppo\n\n' + post.text,
        textFormat: 'plain',
      };
    }
    const resp: CommandResponse = {};
    if (post.delivery) resp.newsDelivery = post.delivery;
    if (post.text) resp.rawText = post.text;
    return resp;
  },
};
