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
  async handle({ services, context }) {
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
