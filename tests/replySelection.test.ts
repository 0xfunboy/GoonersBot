import { describe, expect, it, vi } from 'vitest';
import type { Context } from 'grammy';
import {
  buildChatContext,
  buildIncomingMessageMetadata,
  excludeReply,
} from '../src/telegram/context.js';
import { voiceCommand } from '../src/telegram/handlers/commands/voice.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';

const chat = { id: -20, type: 'supergroup' };
function update(fields?: Record<string, unknown>, extra?: Record<string, unknown>) {
  const from = { id: 101, username: 'requester', is_bot: false };
  const msg = {
    from,
    chat,
    text: '/voice',
    message_id: 11,
    message_thread_id: 7,
    ...extra,
    ...(fields && { reply_to_message: { chat, message_id: 10, message_thread_id: 7, ...fields } }),
  };
  return {
    chat,
    from,
    message: msg,
    msg,
    me: { id: 123 },
    getChatMember: async () => ({ status: 'member' }),
  } as unknown as Context;
}
async function run(ctx: Context) {
  const getLatest = vi.fn().mockResolvedValue({ message: { messageText: 'ultimo' } });
  const findByMessageId = vi.fn().mockResolvedValue(null);
  const synth = vi.fn().mockResolvedValue(Buffer.from('audio'));
  const services = {
    tts: { enabled: true, synth },
    getLanguage: async () => 'italian',
    storage: { messages: { getLatest, findByMessageId } },
  };
  const context = (await buildChatContext(ctx, 'bot'))!;
  const response = await voiceCommand.handle({
    context,
    services,
    message: buildIncomingMessageMetadata(ctx),
  } as unknown as HandlerInput);
  return { context, response, getLatest, findByMessageId, synth };
}
describe('/voice reply source selection', () => {
  it.each([
    { message_thread_id: 5 },
    { chat: { id: -80 } },
    { from: { id: 123, is_bot: true }, has_protected_content: true },
    { has_protected_content: true },
    { text: '/mail bozza' },
    { message_id: 0 },
  ])('refuses an excluded reply without reading another text %j', async (fields) => {
    const result = await run(update({ text: 'escluso', ...fields }));
    expect(result.context.replyExcluded).toBe(true);
    expect(result.response).toEqual({ text: 'voice_excluded' });
    expect(result.synth).not.toHaveBeenCalled();
    expect(result.getLatest).not.toHaveBeenCalled();
    expect(result.findByMessageId).not.toHaveBeenCalled();
  });
  it.each([{ external_reply: {} }, { quote: { text: 'parziale' } }, { reply_to_story: { id: 2 } }])(
    'keeps unavailable replies distinct from bare commands %j',
    async (extra) => {
      const result = await run(update(undefined, extra));
      expect(result.response).toEqual({ text: 'voice_excluded' });
      expect(result.getLatest).not.toHaveBeenCalled();
      expect(result.synth).not.toHaveBeenCalled();
    },
  );
  it.each(['text', 'caption'])('voices the complete %s of a valid reply', async (field) => {
    const sample = 'a'.repeat(4090) + ' FINE.';
    const result = await run(update({ [field]: sample }, { quote: { text: 'a' } }));
    expect(result.synth).toHaveBeenCalledWith(sample, 'italian');
    expect(result.getLatest).not.toHaveBeenCalled();
  });
  it('only considers the latest text for a standalone command', async () => {
    const bare = await run(update());
    expect(bare.getLatest).toHaveBeenCalledWith(-20, 7);
    expect(bare.synth).toHaveBeenCalledWith('ultimo', 'italian');
    const cited = await run(update({}));
    expect(cited.findByMessageId).toHaveBeenCalledWith(-20, 10, 7);
    expect(cited.synth).not.toHaveBeenCalled();
    expect(cited.getLatest).not.toHaveBeenCalled();
  });
});

it('retains the denial when privacy middleware has already removed the reply and quote', async () => {
  const ctx = update({ text: 'privato' }, { quote: { text: 'privato' } });
  excludeReply(ctx.message!);
  expect(ctx.message?.reply_to_message).toBeUndefined();
  expect(ctx.message?.quote).toBeUndefined();
  const result = await run(ctx);
  expect(result.response).toEqual({ text: 'voice_excluded' });
  expect(result.synth).not.toHaveBeenCalled();
  expect(result.getLatest).not.toHaveBeenCalled();
});

it.each([false, true])(
  'rechecks the stored source before sending a long note (initially allowed %s)',
  async (initiallyAllowed) => {
    const ctx = update();
    const context = (await buildChatContext(ctx, 'bot'))!;
    const allowsSources = vi.fn().mockResolvedValueOnce(initiallyAllowed).mockResolvedValue(false);
    const synth = vi.fn().mockResolvedValue(Buffer.from('audio'));
    const getLatest = vi
      .fn()
      .mockResolvedValue({ messageId: 17, message: { messageText: 'esempio' } });
    const services = {
      storage: { messages: { getLatest }, memoryPrivacy: { allowsSources } },
      getLanguage: async () => 'italian',
      tts: { enabled: true, synth },
    };
    const result = await voiceCommand.handle({ services, context } as unknown as HandlerInput);
    expect(result).toEqual({ text: 'voice_excluded' });
    expect(synth).toHaveBeenCalledTimes(initiallyAllowed ? 1 : 0);
    expect(allowsSources).toHaveBeenCalledWith(-20, [17]);
  },
);
