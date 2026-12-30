import type { Context } from 'grammy';
import type { ChatContext, IncomingMessage, Person } from '../domain/types.js';
import type { Services } from '../services/index.js';
import type { TurnBudget } from './turnBudget.js';
import { localizeResponse, sendResponse } from './render.js';
import { splitTelegramText } from './format.js';
import { redactSecrets } from '../utils/secrets.js';

/** One direct text prompt, without profile, conversation, social, tools, media or debug writes.
 * Technical receipts contain an opaque source key only. They prevent later quotes from becoming
 * memories, even after the user switches the preference off.
 */
export async function replyWithoutHistory(
  ctx: Context,
  services: Services,
  person: Person,
  context: ChatContext,
  message: IncomingMessage,
  meter: TurnBudget,
  addressed: boolean,
): Promise<void> {
  const block = async (id?: number) => {
    if (id) await services.storage.memoryPrivacy.blockSources(context.chatId, [id]);
  };
  if (!addressed) return;
  const text = message.messageText.trim();
  if (!text || message.currentMediaKind) {
    await sendResponse(
      ctx,
      await localizeResponse(services, context.chatId, { text: 'session_blocked' }),
    );
    return;
  }
  if (!(await meter.admit(true, services.bypassesGroupPlan(person, context)))) return;
  const revision = await services.storage.terms.revision(person.telegramId);
  if (revision === null) return;
  const plan = await services.planForTurn(person, context);
  const model = services.modelForPlan(plan);
  let result;
  try {
    result = await services.llm.chatCompletion({
      system:
        'Answer only the current text in the user’s language. No previous messages, memory or tools are available. Never claim to carry out external actions. Keep the answer concise.',
      messages: [{ role: 'user', content: redactSecrets(text) }],
      ...(model ? { model } : {}),
      maxTokens: 800,
    });
  } catch {
    // Do not propagate provider error bodies or user prompts to durable ingress records.
    await sendResponse(
      ctx,
      await localizeResponse(services, context.chatId, { text: 'generation_failed' }),
    );
    return;
  }
  if (
    revision !== (await services.storage.terms.revision(person.telegramId)) ||
    !(await services.storage.terms.withoutHistory(
      person.telegramId,
      context.chatId,
      context.threadId ?? null,
    ))
  )
    return;
  const body = result.text.trim();
  if (!body) return;
  for (const chunk of splitTelegramText(body)) {
    const sent = await sendResponse(ctx, { text: chunk, textFormat: 'plain' });
    await block(sent?.message_id);
  }
}
