import { describe, it, expect, vi } from 'vitest';
import type { Context } from 'grammy';
import type { ChatContext, Person } from '../src/domain/types.js';
import type { Services } from '../src/services/index.js';
import type { Env } from '../src/config/env.js';
import { handleActiveGames } from '../src/telegram/handlers/activeGames.js';
import { loadMessageHistory } from '../src/telegram/handlers/messageHistory.js';
import { prepareIncomingMedia } from '../src/telegram/handlers/incomingMedia.js';

const person: Person = { telegramId: 42, userHandle: '@player' };
const context: ChatContext = {
  chatId: -91,
  threadId: 8,
  messageId: 14,
  isGroup: true,
  isBotMentioned: true,
  isGroupAdmin: false,
  isReplyToBot: false,
};

describe('Telegram message phases', () => {
  it('lets Paroliere consume an overlapping game command once, scoped to the current topic and player', async () => {
    const leaderboard = vi.fn().mockResolvedValue('Classifica');
    const forTopic = vi.fn().mockReturnValue({
      getActiveGame: vi.fn().mockResolvedValue({ teamIds: [42] }),
      getLeaderboardText: leaderboard,
    });
    const cruciverba = vi.fn();
    const reply = vi.fn().mockResolvedValue({ message_id: 75 });
    const handled = await handleActiveGames({
      ctx: { reply } as unknown as Context,
      person,
      context,
      services: {
        paroliere: { forTopic },
        cruciverba: { getActiveGame: cruciverba },
      } as unknown as Services,
      message: { messageText: 'classifica' },
      addressed: true,
      botUsername: 'bot',
    });
    expect(handled).toBe(true);
    expect(forTopic).toHaveBeenCalledWith(8, 14, 42);
    expect(leaderboard).toHaveBeenCalledWith(-91);
    expect(cruciverba).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
  });
  it('continues to Cruciverba when the player is outside the first team and ignores ordinary chat', async () => {
    const guess = vi.fn().mockResolvedValue({ message: 'Ok', status: 'invalid' });
    const reply = vi.fn().mockResolvedValue({ message_id: 76 });
    const receipt = vi.fn();
    const turn = {
      ctx: { reply } as unknown as Context,
      person,
      context,
      services: {
        paroliere: { getActiveGame: async () => ({ teamIds: [93] }) },
        cruciverba: {
          getActiveGame: async () => ({ teamIds: [42], roundNumber: 3 }),
          guess,
          setTransientMessageIds: receipt,
        },
      } as unknown as Services,
      message: { messageText: '4O Sole' },
      addressed: true,
      botUsername: 'bot',
    };
    expect(await handleActiveGames(turn)).toBe(true);
    expect(guess).toHaveBeenCalledWith(-91, expect.objectContaining({ telegramId: 42 }), '4O SOLE');
    expect(receipt).toHaveBeenCalledWith(-91, 3, [76]);
    turn.message.messageText = 'Come stai?';
    expect(await handleActiveGames(turn)).toBe(false);
    expect(reply).toHaveBeenCalledOnce();
  });
  it('applies feedback once to a deduplicated exact reply before routing', async () => {
    const reply = {
      _id: 'a',
      messageId: 11,
      messageIds: [11, 12],
      createdAt: new Date(),
      usedMemoryIds: ['m1'],
    };
    const recent = vi.fn().mockResolvedValue([reply]);
    const feedback = vi.fn().mockResolvedValue(undefined);
    const adjust = vi.fn().mockResolvedValue(undefined);
    const services = {
      storage: { botReplies: { getRecent: recent, getRecentFor: recent, setFeedback: feedback } },
      conversation: { getRecent: vi.fn().mockResolvedValue([]) },
      modes: { getActive: vi.fn().mockResolvedValue(null) },
      lore: { adjustSalience: adjust },
    } as unknown as Services;
    const result = await loadMessageHistory(
      services,
      person,
      { ...context, repliedToMessageId: 12 },
      { messageText: 'troppo lungo' },
    );
    expect(recent).toHaveBeenCalledWith(-91, 10, 8);
    expect(recent).toHaveBeenCalledWith(-91, '@player', 8, 8);
    expect(result.recentReplies).toHaveLength(1);
    expect(result.recentNegativeFeedback).toBe(true);
    expect(feedback).toHaveBeenCalledTimes(1);
    expect(adjust).toHaveBeenCalledWith('m1', -0.1, false);
  });
  it('stops before media download on denied quota and preserves the original text for subsequent routing', async () => {
    const getFile = vi.fn();
    const getLanguage = vi.fn().mockResolvedValue('italian');
    const turn = {
      ctx: { message: { voice: { file_id: 'a' } }, api: { getFile } } as unknown as Context,
      person,
      context,
      services: { getLanguage } as unknown as Services,
      env: {} as Env,
      addressed: true,
      bypassGroupPlan: false,
      meter: { admit: vi.fn().mockResolvedValue(undefined) },
      message: {
        messageText: 'Richiesta',
        timestamp: new Date(),
        currentMediaKind: 'voice' as const,
      },
    };
    expect(await prepareIncomingMedia(turn)).toBeNull();
    expect(getFile).not.toHaveBeenCalled();
    expect(getLanguage).not.toHaveBeenCalled();
    expect(await prepareIncomingMedia({ ...turn, addressed: false })).toEqual({
      authoredTextBeforeMedia: 'Richiesta',
      wasVoice: true,
      language: 'italian',
    });
    expect(turn.meter.admit).toHaveBeenCalledTimes(1);
    expect(getFile).not.toHaveBeenCalled();
  });
});
