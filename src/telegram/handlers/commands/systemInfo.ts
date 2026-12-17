import type { CommandSpec, HandlerInput } from '../types.js';
import { Priority } from '../types.js';

/** /models - configured model identifiers only; endpoints and credentials never leave config. */
export const modelsCommand: CommandSpec = {
  command: 'models',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.LAST,
  async handle({ services, person, context }: HandlerInput) {
    return {
      rawText: await services.systemInfo.report({
        chatId: context.chatId,
        scopes: ['models'],
        operatorSession: services.bypassesGroupPlan(person, context),
      }),
      textFormat: 'plain',
    };
  },
};

/** /quota - current internal group counters; it does not spend a conversational turn. */
export const quotaCommand: CommandSpec = {
  command: 'quota',
  aliases: ['quotas'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.LAST,
  async handle({ services, person, context }: HandlerInput) {
    return {
      rawText: await services.systemInfo.report({
        chatId: context.chatId,
        scopes: ['quota'],
        operatorSession: services.bypassesGroupPlan(person, context),
      }),
      textFormat: 'plain',
    };
  },
};

/** /botinfo - stable project identity; operational secrets are deliberately absent. */
export const botinfoCommand: CommandSpec = {
  command: 'botinfo',
  aliases: ['aboutbot'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.LAST,
  async handle({ services, context }: HandlerInput) {
    const language = await services.getLanguage(context.chatId);
    return {
      rawText:
        services.localizer.t('botinfo_text', {}, language) ??
        'Gooneuro (@GooNeuroBot) — created and maintained by funboy, written in strict TypeScript for Node.js ESM. GemRouter is the model gateway managed by funboy.',
      textFormat: 'plain',
    };
  },
};
