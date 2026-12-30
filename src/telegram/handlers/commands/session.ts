import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';

export const sessionCommand: CommandSpec = {
  command: 'sessione',
  aliases: ['session'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle({ services, context, person, args }) {
    const option = args[0]?.toLowerCase() ?? 'stato';
    const enable = ['privata', 'private', 'on'].includes(option);
    const disable = ['normale', 'normal', 'off'].includes(option);
    if (args.length > 1 || !(enable || disable || ['stato', 'status'].includes(option)))
      return { text: 'session_usage' };
    let active = context.withoutHistory;
    if (enable || disable) {
      const changed = await services.storage.terms.setWithoutHistory(
        person.telegramId,
        context.chatId,
        context.threadId ?? null,
        enable,
      );
      if (!changed) return { text: 'session_unavailable' };
      active = enable;
    }
    return { text: active ? 'session_private' : 'session_normal' };
  },
};
