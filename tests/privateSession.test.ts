import { describe, expect, it, vi } from 'vitest';
import type { Context } from 'grammy';
import type { Services } from '../src/services/index.js';
import type { ChatContext, Person } from '../src/domain/types.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import { handleMessage } from '../src/telegram/handlers/message.js';
import { factsCommand, forgetCommand } from '../src/telegram/handlers/commands/facts.js';
import { sessionCommand } from '../src/telegram/handlers/commands/session.js';
import type { Env } from '../src/config/env.js';

const person: Person = { userHandle: '@new', telegramId: 42 };
const context: ChatContext = {
  chatId: -123,
  threadId: 8,
  messageId: 1,
  isGroup: true,
  isGroupAdmin: false,
  isBotMentioned: true,
  isReplyToBot: false,
};
function fixture() {
  const reply = vi.fn().mockResolvedValue({ message_id: 22 });
  const ctx = {
    chat: { id: context.chatId },
    message: { message_id: 1 },
    reply,
  } as unknown as Context;
  const post = vi.fn().mockResolvedValue({ text: 'ok' });
  const memoryPrivacy = { blockSources: vi.fn() };
  const terms = {
    revision: vi.fn().mockResolvedValue(1),
    withoutHistory: vi.fn().mockResolvedValue(true),
    setWithoutHistory: vi.fn().mockResolvedValue(true),
  };
  const conversation = {
    isStarted: async () => true,
    isTrackingEnabled: async () => true,
    getRecent: vi.fn(),
    addUserMessage: vi.fn(),
    addBotMessage: vi.fn(),
  };
  const services = {
    initializeContext: vi.fn(),
    getLanguage: async () => 'italian',
    storage: { memoryPrivacy, terms },
    conversation,
    terms: { hasAccepted: async () => true, hasDeclined: async () => false },
    llm: { chatCompletion: post },
    permissions: { checkAll: async () => true, isBotAdminPerson: () => false },
    usage: { isUnderLimit: async () => true, record: vi.fn() },
    quota: { admitConversation: async () => ({ allowed: true, tokenReservation: 0 }) },
    isApproved: () => true,
    bypassesGroupPlan: () => false,
    planForTurn: async () => ({ id: 'free' }),
    modelForPlan: () => 'basic',
    localizer: { t: (key: string) => key },
  } as unknown as Services;
  const run = (params: Partial<ChatContext> = {}) =>
    handleMessage(
      ctx,
      person,
      { ...context, withoutHistory: true, repliedToText: 'do not send', ...params },
      { messageText: 'hello', timestamp: new Date() },
      { services, env: {} as Env, botUsername: 'gooneuro' },
    );
  return { post, terms, conversation, reply, memoryPrivacy, services, run };
}
function input(services: Services, args: string[]): HandlerInput {
  return {
    services,
    context,
    person,
    args,
    message: { messageText: '', timestamp: new Date() },
    addressed: true,
    botUsername: 'gooneuro',
  };
}
describe('history-free Telegram session', () => {
  it('handles a direct question with just that text, no conversation or tool reads, and blocks delayed quotes', async () => {
    const f = fixture();
    await f.run();
    expect(f.post).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [{ role: 'user', content: 'hello' }], model: 'basic' }),
    );
    expect(f.reply).toHaveBeenCalledOnce();
    expect(f.memoryPrivacy.blockSources.mock.calls).toEqual([[-123, [22]]]);
    expect(f.conversation.getRecent).not.toHaveBeenCalled();
    expect(f.conversation.addUserMessage).not.toHaveBeenCalled();
    expect(f.conversation.addBotMessage).not.toHaveBeenCalled();
  });
  it('leaves passive traffic unanswered and honours a mid-generation revocation', async () => {
    const f = fixture();
    await f.run({ isBotMentioned: false });
    expect(f.post).not.toHaveBeenCalled();
    f.terms.revision.mockResolvedValueOnce(1).mockResolvedValueOnce(null);
    await f.run();
    expect(f.post).toHaveBeenCalledOnce();
    expect(f.reply).not.toHaveBeenCalled();
  });
  it('switches the preference only for the verified actor and topic after acceptance', async () => {
    const f = fixture();
    expect(sessionCommand.needsTermsAccepted).toBe(true);
    expect((await sessionCommand.handle(input(f.services, ['private'])))?.text).toBe(
      'session_private',
    );
    expect((await sessionCommand.handle(input(f.services, ['normale'])))?.text).toBe(
      'session_normal',
    );
    expect(f.terms.setWithoutHistory.mock.calls).toEqual([
      [42, -123, 8, true],
      [42, -123, 8, false],
    ]);
    expect((await sessionCommand.handle(input(f.services, ['privata', '@other'])))?.text).toBe(
      'session_usage',
    );
    expect(f.terms.setWithoutHistory).toHaveBeenCalledTimes(2);
  });
  it('rejects a recycled name as evidence for deleting another user’s message', async () => {
    const f = fixture();
    const cmd = input(f.services, []);
    const check = vi.fn().mockResolvedValue({ telegramId: 55, handle: person.userHandle });
    Object.assign(f.services.storage, { messages: { findByMessageId: check } });
    const result = await forgetCommand.handle({
      ...cmd,
      context: { ...context, repliedToMessageId: 44 },
    });
    expect(result?.text).toBe('forget_forbidden');
  });
  it('renders source, UTC date, retention and deletion ID in the selected topic, never DM-only entries in a group', async () => {
    const f = fixture();
    f.terms.withoutHistory.mockResolvedValue(false);
    const id = '000000000000000000000001';
    const list = vi.fn().mockResolvedValue([
      {
        _id: id,
        source: 'auto',
        text: 'I read manga',
        firstSeenAt: new Date('2026-03-05'),
        sourceMessageIds: [10],
      },
    ]);
    Object.assign(f.services.storage, {
      users: { listAliasesByTelegramId: async () => ['@old', '@new'] },
      memoryItems: { listForActor: list },
    });
    const result = await factsCommand.handle(input(f.services, []));
    expect(list).toHaveBeenCalledWith(-123, 8, { telegramId: 42, aliases: ['@old', '@new'] });
    for (const text of [
      '2026-03-05',
      '#10',
      'senza scadenza automatica',
      'dedotto',
      '/forget ' + id,
    ])
      expect(result?.rawText).toContain(text);
    expect(result?.textFormat).toBe('plain');
    expect((await factsCommand.handle(input(f.services, ['@alice'])))?.text).toBe(
      'facts_forbidden',
    );
    expect(list).toHaveBeenCalledOnce();
  });
});
