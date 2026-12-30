import { inRollout } from '../config/rollout.js';
import { actorKey } from '../utils/handles.js';
import { publishOnce } from '../services/autonomousPoster.js';
import { renderTelegramText } from './format.js';
import type { Context as GrammyContext } from 'grammy';
import type { Permission, Services } from '../services/index.js';
import type { CommandSpec, CallbackSpec, HandlerInput } from './handlers/types.js';
import {
  buildChatContext,
  buildIncomingMessageMetadata,
  buildPerson,
  scopedReply,
} from './context.js';
import { loadTurnMedia, speechStillAllowed } from './speech.js';
import { localizeResponse, sendResponse, scheduleDelete } from './render.js';
import { termsKeyboard, termsHeader } from './handlers/shared.js';
import { parseArgs } from '../utils/args.js';
import { parseCallbackData } from './keyboards.js';
import { childLogger } from '../utils/logger.js';
import {
  currentLlmUsage,
  runWithGroupPlan,
  currentModelAttempts,
} from '../providers/llm/requestContext.js';

import { mediaCostFlags } from './turnBudget.js';
import { prepareSpeechCommand } from './speechJobs.js';

const log = childLogger('dispatch');

// Commands always allowed without approval (the rest require admin / approved user / approved chat).
// `terms` is an alias of `tos`, so the spec.command checked here is 'tos'.
const HISTORY_FREE_COMMANDS = new Set(['sessione', 'help', 'tos', 'forget', 'clearfacts', 'usage']);
const BASIC_COMMANDS = new Set(['start', 'tos', 'help']);

export interface DispatchDeps {
  services: Services;
  botUsername: string;
}

interface CommandAccounting {
  bypassGroupPlan: boolean;
  tokenReservation: number;
}

/** Shared pre-handler bootstrap: build input, init context, permission + terms gate. */
async function prepare(
  ctx: GrammyContext,
  deps: DispatchDeps,
  permissions: readonly Permission[],
  needsTermsAccepted: boolean,
  args: string[],
): Promise<{ input: HandlerInput } | { denied: 'auth' } | { skip: true } | { terms: true }> {
  const { services, botUsername } = deps;
  const person = buildPerson(ctx);
  const context = await buildChatContext(ctx, botUsername);
  if (!person || !context) return { skip: true };
  // Explicit interactions (commands/callbacks) are always "addressed".
  const message = buildIncomingMessageMetadata(ctx);

  await services.initializeContext(person, context);

  const input: HandlerInput = {
    services,
    person,
    context,
    message,
    args,
    botUsername,
    addressed: true,
    api: ctx.api,
  };

  const ok = await services.permissions.checkAll(permissions, person, context);
  if (!ok) return { denied: 'auth' };

  if (needsTermsAccepted) {
    if (await services.terms.hasDeclined(person.userHandle, person.telegramId))
      return { skip: true };
    if (!(await services.terms.hasAccepted(person.userHandle, person.telegramId)))
      return { terms: true };
  }

  return { input };
}

export async function runCommand(
  ctx: GrammyContext,
  spec: CommandSpec,
  deps: DispatchDeps,
): Promise<void> {
  // Anti-spam: drop commands over the per-user/per-chat rate limit BEFORE any DB/LLM work.
  const rlKey = `${ctx.chat?.id ?? 0}:${ctx.from?.id ?? 0}`;
  if (!deps.services.commandRateLimit.tryAcquire(rlKey)) {
    log.debug({ key: rlKey, command: spec.command }, 'command rate-limited');
    return;
  }
  const args = parseArgs(ctx.message?.text ?? ctx.message?.caption ?? '');
  const prepared = await prepare(ctx, deps, spec.permissions, spec.needsTermsAccepted, args);
  // Approval gate: non-basic commands require an admin / approved user / approved chat. Everyone
  // else (incl. private DMs) is limited to the basic commands and gets the "request approval" notice.
  if ('input' in prepared && !BASIC_COMMANDS.has(spec.command)) {
    if (!(await requireApproval(ctx, deps, prepared.input))) return;
  }
  if (
    'input' in prepared &&
    prepared.input.context.withoutHistory &&
    !HISTORY_FREE_COMMANDS.has(spec.command)
  ) {
    await sendResponse(
      ctx,
      await localizeResponse(deps.services, prepared.input.context.chatId, {
        text: 'session_blocked',
      }),
    );
    return;
  }
  if (
    'input' in prepared &&
    spec.command === 'trascrivi' &&
    !inRollout(deps.services.config.env, prepared.input.context.chatId, 'speech')
  ) {
    await ctx.reply('Trascrizione temporaneamente non disponibile in questa chat.');
    return;
  }
  let accounting: CommandAccounting | undefined;
  const newsHistory =
    spec.command === 'news' &&
    ['novita', 'novità'].includes(args[0]?.toLowerCase() ?? '') &&
    args.length === 1;
  if ('input' in prepared && spec.quotaConversation && !newsHistory) {
    const { person, context, message } = prepared.input;
    if (
      !(await deps.services.usage.isUnderLimit(
        actorKey(person.telegramId),
        message.messageText,
        ...mediaCostFlags(message),
      ))
    ) {
      const localized = await localizeResponse(deps.services, context.chatId, {
        text: 'usage_limit_exceeded',
        vars: {
          user_handle: person.userHandle,
          usage_limit: await deps.services.usage.getLimit(actorKey(person.telegramId)),
        },
      });
      await sendResponse(ctx, localized);
      return;
    }

    const bypassGroupPlan = deps.services.bypassesGroupPlan(person, context);
    const decision = bypassGroupPlan
      ? { allowed: true as const, tokenReservation: 0 }
      : await deps.services.quota.admitConversation({
          chatId: context.chatId,
          telegramId: person.telegramId,
          passive: false,
          // Some command handlers use no LLM at all (voice/music), so do not reject them merely
          // because a generic token reservation does not fit. Provider-level metering below still
          // records every token actually spent by commands that do call an LLM.
          reserveTokens: false,
        });
    if (!decision.allowed) {
      const localized = await localizeResponse(deps.services, ctx.chat?.id ?? 0, {
        text: 'group_quota_exceeded',
        vars: {
          reason: decision.reason ?? 'limit',
          retry_after: decision.retryAfterSeconds ?? 0,
        },
      });
      await sendResponse(ctx, localized);
      return;
    }
    accounting = {
      bypassGroupPlan,
      tokenReservation: decision.tokenReservation ?? 0,
    };
  }
  await finish(
    ctx,
    deps,
    prepared,
    async (input) => {
      if (accounting && ['trascrivi', 'vision', 'gif'].includes(spec.command)) {
        if (spec.command === 'trascrivi') {
          const deferred = await prepareSpeechCommand(ctx, input);
          if (deferred) return deferred;
        } else {
          const denied = await loadTurnMedia(ctx, input, {
            image: true,
            voice: false,
            documents: spec.command === 'vision',
            skipReplyMedia: Boolean(input.message.currentMediaKind),
          });
          if (denied) return denied;
        }
      }
      if (spec.command === 'posta') {
        const result = await spec.handle(input);
        if (result?.rawText)
          await ctx
            .reply(result.rawText, {
              protect_content: true,
              link_preview_options: { is_disabled: true },
            })
            .catch(() =>
              log.warn({ chatId: input.context.chatId }, 'private mail receipt unconfirmed'),
            );
        return null;
      }
      return spec.handle(input);
    },
    accounting,
  );
}

export async function runCallback(
  ctx: GrammyContext,
  spec: CallbackSpec,
  deps: DispatchDeps,
): Promise<void> {
  await ctx.answerCallbackQuery().catch(() => undefined);
  if (spec.ownerOnly && !callbackBelongsToActor(ctx)) return;
  const data = ctx.callbackQuery?.data ?? '';
  const { args } = parseCallbackData(data);
  const prepared = await prepare(ctx, deps, spec.permissions, spec.needsTermsAccepted, args);
  if ('input' in prepared && !spec.approvalExempt) {
    if (!(await requireApproval(ctx, deps, prepared.input))) return;
  }
  if (
    'input' in prepared &&
    prepared.input.context.withoutHistory &&
    spec.action !== 'terms_response'
  )
    return;
  await finish(ctx, deps, prepared, (input) => spec.handle(input));
}

async function finish(
  ctx: GrammyContext,
  deps: DispatchDeps,
  prepared: Awaited<ReturnType<typeof prepare>>,
  run: (input: HandlerInput) => Promise<import('../domain/types.js').CommandResponse | null>,
  accounting?: CommandAccounting,
): Promise<void> {
  const { services } = deps;
  const chatId = ctx.chat?.id ?? 0;

  if ('skip' in prepared) return;
  if ('denied' in prepared) {
    const localized = await localizeResponse(services, chatId, { text: 'not_authenticated' });
    await sendResponse(ctx, localized);
    return;
  }
  if ('terms' in prepared) {
    const language = await services.getLanguage(chatId);
    const header = termsHeader();
    const localized = await localizeResponse(services, chatId, {
      text: 'terms_text',
      keyboard: termsKeyboard(services, language),
      ...(header ? { imageBuffer: header } : {}),
    });
    const sent = await sendResponse(ctx, localized);
    scheduleDelete(ctx, sent, 60_000); // personal prompt: self-destruct if not signed in 1 minute
    return;
  }

  let sending = false;
  let modelAttempts: ReturnType<typeof currentModelAttempts> = [];
  let meteredUsage: ReturnType<typeof currentLlmUsage>;
  let providerUsage: import('../domain/types.js').CommandResponse['usage'];
  let plan: Awaited<ReturnType<Services['planForTurn']>> | undefined;
  try {
    plan = await services.planForTurn(prepared.input.person, prepared.input.context);
    const response = await runWithGroupPlan(
      plan.id,
      async () => {
        try {
          const value = await run(prepared.input);
          providerUsage = value?.usage;
          return value;
        } finally {
          meteredUsage = currentLlmUsage();
          modelAttempts = currentModelAttempts();
        }
      },
      { chatId },
    );
    if (!response) return;
    // Terms prompts disappear; durable action prompts may instead remain as an audit trail with
    // their now-consumed buttons removed.
    try {
      if (response.deleteOrigin && ctx.callbackQuery) {
        await ctx.deleteMessage().catch(() => undefined);
      } else if (response.clearOriginKeyboard && ctx.callbackQuery?.message?.message_id) {
        await ctx.api
          .editMessageReplyMarkup(
            prepared.input.context.chatId,
            ctx.callbackQuery.message.message_id,
            {
              reply_markup: { inline_keyboard: [] },
            },
          )
          .catch(() => undefined);
      }
      // /del: delete the replied-to bot message and optionally the command message itself.
      if (response.deleteRepliedMessage) {
        await ctx.api
          .deleteMessage(prepared.input.context.chatId, response.deleteRepliedMessage)
          .catch(() => undefined);
      }
      if (response.deleteOriginCommand && ctx.message?.message_id) {
        await ctx.api
          .deleteMessage(prepared.input.context.chatId, ctx.message.message_id)
          .catch(() => undefined);
      }
      // If the response has no text content after deletions, skip the send step.
      if (
        response.deleteRepliedMessage &&
        !response.text &&
        !response.rawText &&
        !response.imageBuffer &&
        !response.imageUrl
      ) {
        return;
      }
      const localized = await localizeResponse(services, prepared.input.context.chatId, response);
      if (!(await speechStillAllowed(prepared.input))) return;
      sending = true;
      const sent =
        response.newsDelivery && response.rawText
          ? await publishOnce(response.newsDelivery, () => {
              const rendered = renderTelegramText(response.rawText!, 'markdown');
              return ctx.reply(rendered.text, { parse_mode: rendered.parseMode });
            })
          : await sendResponse(ctx, localized);
      if (response.ephemeralMs) scheduleDelete(ctx, sent, response.ephemeralMs);
    } finally {
      response.afterSend?.();
    }
  } catch (err) {
    if (sending) {
      log.warn({ chatId }, 'command delivery or receipt unconfirmed');
      return;
    }
    log.error({ error: err instanceof Error ? err.name : 'unknown' }, 'handler failed');
    const localized = await localizeResponse(services, chatId, { text: 'generation_failed' });
    await sendResponse(ctx, localized).catch(() => undefined);
  } finally {
    if (accounting) {
      await settleCommandAccounting(
        services,
        prepared.input,
        accounting,
        plan,
        meteredUsage,
        providerUsage,
        modelAttempts,
      );
    }
  }
}

async function requireApproval(
  ctx: GrammyContext,
  deps: DispatchDeps,
  input: HandlerInput,
): Promise<boolean> {
  if (deps.services.isApproved(input.person, input.context)) return true;
  const localized = await localizeResponse(deps.services, input.context.chatId, {
    text: 'approval_required',
    vars: { admin_handle: deps.services.adminContact() },
  });
  await sendResponse(ctx, localized);
  return false;
}

function callbackBelongsToActor(ctx: GrammyContext): boolean {
  const message = ctx.callbackQuery?.message;
  if (!message || !('reply_to_message' in message)) return true;
  const reply = scopedReply(message);
  if (message.reply_to_message && !reply) return false;
  const ownerId = reply?.from?.id;
  return ownerId === undefined || ownerId === ctx.from?.id;
}

async function settleCommandAccounting(
  services: Services,
  input: HandlerInput,
  accounting: CommandAccounting,
  plan: Awaited<ReturnType<Services['planForTurn']>> | undefined,
  usage: ReturnType<typeof currentLlmUsage>,
  providerUsage: import('../domain/types.js').CommandResponse['usage'],
  modelAttempts: ReturnType<typeof currentModelAttempts>,
): Promise<void> {
  const inputTokens = usage?.inputTokens ?? 0;
  const outputTokens = usage?.outputTokens ?? 0;
  const totalTokens = inputTokens + outputTokens;
  const imageCalls = providerUsage?.imageCalls ?? 0;
  const transcriptionCalls = providerUsage?.transcriptionCalls ?? 0;
  const visionCalls = providerUsage?.visionCalls ?? 0;

  if (!accounting.bypassGroupPlan) {
    await services.quota
      .recordLlmTokens(input.context.chatId, totalTokens, accounting.tokenReservation)
      .catch((err) => log.error({ err }, 'command group token accounting failed'));
  }
  if (
    (!modelAttempts.length &&
      !usage?.calls &&
      imageCalls === 0 &&
      transcriptionCalls === 0 &&
      visionCalls === 0) ||
    !plan
  ) {
    return;
  }

  await services.usage
    .record({
      handle: actorKey(input.person.telegramId),
      chatId: input.context.chatId,
      provider: services.llm.name,
      model: services.modelForPlan(plan, services.config.llm.model) ?? null,
      inputTokens,
      outputTokens,
      estimatedTokens: usage?.estimated ? totalTokens : 0,
      imageCalls,
      transcriptionCalls,
      ...(modelAttempts.length ? { modelAttempts } : {}),
      audioSeconds: providerUsage?.audioSeconds ?? 0,
      visionCalls,
      points: totalTokens + imageCalls * 100 + transcriptionCalls * 500,
      costEstimate: 0,
    })
    .catch((err) => log.error({ err }, 'command user usage accounting failed'));
}
