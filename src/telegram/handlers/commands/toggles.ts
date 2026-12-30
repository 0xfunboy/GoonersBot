import { parseQuietHours } from '../../../news/preferences.js';
import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';

/** /conversationtracker - toggle passive conversation tracking. */
export const conversationtrackerCommand: CommandSpec = {
  command: 'conversationtracker',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context }) {
    const on = await services.storage.chats.switchConversationTracker(context.chatId);
    return { text: on ? 'conversation_tracker_turned_on' : 'conversation_tracker_turned_off' };
  },
};

/** /autoengage - toggle opt-in passive replies for this chat. Group quotas still apply. */
export const autoengageCommand: CommandSpec = {
  command: 'autoengage',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context }) {
    const on = await services.storage.chats.switchAutoengage(context.chatId);
    return { text: on ? 'autoengage_turned_on' : 'autoengage_turned_off' };
  },
};

/** /autopost - toggle autonomous news posts for this chat. */
export const autopostCommand: CommandSpec = {
  command: 'autopost',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context, args = [] }) {
    const chats = services.storage.chats;
    const chatId = context.chatId;
    if (args.length) {
      const field = args[0]?.toLowerCase();
      if (field === 'orari') {
        const quietHours = args[1] === 'off' ? null : parseQuietHours(args[1], args[2]);
        if (!quietHours && args[1] !== 'off')
          return { rawText: 'Usa /autopost orari 23:00 08:00 oppure /autopost orari off.' };
        await chats.setEditorial(chatId, { quietHours });
      } else if (field === 'preferisci' || field === 'escludi') {
        const items = args
          .slice(1)
          .join(' ')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (!items.length || items.length > 12 || items.some((s) => s.length > 60))
          return {
            rawText:
              'Indica fino a 12 termini separati da virgole, massimo 60 caratteri ciascuno. Usa off per azzerare.',
          };
        const terms = items[0] === 'off' ? [] : items;
        await chats.setEditorial(
          chatId,
          field === 'preferisci' ? { newsPreferred: terms } : { newsExcluded: terms },
        );
      } else if (field !== 'stato') {
        return {
          rawText:
            'Usa /autopost stato, orari, preferisci oppure escludi. Il comando senza argomenti cambia lo stato.',
        };
      }
      const chat = await chats.get(chatId);
      return {
        rawText: [
          'News automatiche · ' + (chat?.autopost ? 'attive' : 'spente'),
          'Pausa news e immagini · ' +
            (chat?.quietHours
              ? chat.quietHours.start + ' – ' + chat.quietHours.end + ' (Roma)'
              : 'nessuna'),
          'Preferiti · ' + (chat?.newsPreferred?.join(', ') || 'nessuno'),
          'Esclusi · ' + (chat?.newsExcluded?.join(', ') || 'nessuno'),
          '/news anteprima per vedere una proposta',
        ].join('\n'),
        textFormat: 'plain',
      };
    }
    const on = await services.storage.chats.switchAutopost(context.chatId);
    return { text: on ? 'autopost_turned_on' : 'autopost_turned_off' };
  },
};

/** /imageautopost - toggle autonomous generated-image posts for this chat (independent from /autopost). */
export const imageautopostCommand: CommandSpec = {
  command: 'imageautopost',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context }) {
    const on = await services.storage.chats.switchImageAutopost(context.chatId);
    return { text: on ? 'image_autopost_turned_on' : 'image_autopost_turned_off' };
  },
};

/** /linkmedia - toggle automatic rehosting of media links for this chat (on by default). */
export const linkmediaCommand: CommandSpec = {
  command: 'linkmedia',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context }) {
    const on = await services.storage.chats.switchLinkMedia(context.chatId);
    return { text: on ? 'linkmedia_turned_on' : 'linkmedia_turned_off' };
  },
};
