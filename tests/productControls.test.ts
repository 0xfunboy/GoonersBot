import { describe, expect, it, vi } from 'vitest';
import { editorialCandidates, inQuietHours, parseQuietHours } from '../src/news/preferences.js';
import {
  currentModelAttempts,
  ModelBudgetExceeded,
  recentModelAttempts,
  runWithGroupPlan,
  startModelAttempt,
} from '../src/providers/llm/requestContext.js';
import { publishOnce, AutonomousPoster } from '../src/services/autonomousPoster.js';
import { DeliveryJournal, requestedLinks } from '../src/telegram/delivery.js';
import { TurnBudget } from '../src/telegram/turnBudget.js';
import { authoredText } from '../src/utils/authoredText.js';

describe('product regressions', () => {
  it('settles both speech sources once even without a conversation result', async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const quota = {
      admitConversation: vi
        .fn()
        .mockResolvedValue({ allowed: true, tokenReservation: 400, reservationId: 'turn' }),
      recordLlmTokens: vi.fn().mockResolvedValue(undefined),
    };
    const usage = { record, isUnderLimit: vi.fn().mockResolvedValue(true) };
    const turn = new TurnBudget(
      {} as never,
      { quota, usage } as never,
      { telegramId: 42, userHandle: '@a' },
      { chatId: -123 } as never,
      {
        messageText: '',
        timestamp: new Date(),
        currentMediaKind: 'audio',
        speechResults: [
          {
            status: 'ok',
            text: 'ciao',
            segments: [],
            source: 'current',
            durationMs: 1200,
            attempts: 1,
          },
          {
            status: 'no_speech',
            text: '',
            segments: [],
            source: 'reply',
            durationMs: 800,
            attempts: 1,
          },
        ],
      },
    );
    await Promise.all([turn.admit(true, false), turn.admit(true, false)]);
    await Promise.all([turn.settle(), turn.settle()]);
    expect(quota.admitConversation).toHaveBeenCalledOnce();
    expect(quota.recordLlmTokens).toHaveBeenCalledWith(-123, 0, 400, 'turn');
    expect(record).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ audioSeconds: 2, transcriptionCalls: 2 }),
    );
  });

  it('isolates provider attempts per chat and enforces a shared limit across retries', async () => {
    await runWithGroupPlan(
      'free',
      async () => {
        const a = startModelAttempt('cortex', 'fixture', 'planned', 1000);
        a.finish('ok', 'observed', { inputTokens: 40, outputTokens: 20, estimated: false });
        startModelAttempt('repair', 'fixture', 'planned', 1000).finish('quota');
        expect(() => startModelAttempt('chat', 'fallback', 'other', 1000)).toThrow(
          ModelBudgetExceeded,
        );
        expect(currentModelAttempts()[0]).toMatchObject({
          stage: 'cortex',
          observed: 'observed',
          tokens: 60,
        });
      },
      { chatId: 71, maxAttempts: 2 },
    );
    expect(recentModelAttempts(71)).toHaveLength(2);
    expect(recentModelAttempts(72)).toEqual([]);
    expect(currentModelAttempts()).toEqual([]);
    await runWithGroupPlan(
      'free',
      async () => {
        expect(() => startModelAttempt('scene', 'fixture', 'planned', 1000)).toThrow(
          ModelBudgetExceeded,
        );
      },
      { timeoutMs: 100 },
    );
  });

  it('keeps authored content separate when loading old history', () => {
    for (const block of [
      'REPLIED MEDIA TRANSCRIPT — SECONDARY CONTEXT',
      'media context',
      'transcript of the replied audio/video',
    ]) {
      expect(authoredText('ciao\n[' + block + ']: sono Paolo')).toBe('ciao');
    }
  });

  it('retains the text receipt and distinguishes a rejected document from an uncertain photo', async () => {
    const journal = new DeliveryJournal();
    journal.record('text', [50]);
    await journal.attempt('document', async () => {
      throw { error_code: 400 };
    });
    await journal.attempt('image', async () => {
      throw new Error('transport');
    });
    expect(journal.partial).toBe(true);
    expect(journal.has('text')).toBe(true);
    expect(journal.has('image')).toBe(false);
    expect(journal.receipts.map((row) => row.status)).toEqual(['delivered', 'rejected', 'unknown']);
    expect(
      requestedLinks({
        linkMediaUrl: 'https://example.test/1',
        generatedArtifacts: [
          { kind: 'link_media', url: 'https://example.test/1' },
          { kind: 'link_media', url: 'https://example.test/2' },
        ],
      }),
    ).toEqual(['https://example.test/1', 'https://example.test/2']);
  });

  it('never sends again if persistence fails after Telegram confirmed the news', async () => {
    const send = vi.fn(async () => ({ message_id: 22 }));
    const receipt = {
      begin: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
      sent: vi.fn().mockRejectedValue(new Error('write lost')),
      release: vi.fn(),
    };
    await publishOnce(receipt, send);
    await publishOnce(receipt, send);
    expect(send).toHaveBeenCalledOnce();
    expect(receipt.release).not.toHaveBeenCalled();
  });

  it.each(['empty', 'denied', 'failed'] as const)(
    'never substitutes an image for %s news',
    async (mode) => {
      const images = { enabled: true, find: vi.fn() };
      const history = { reserve: vi.fn(async () => true), release: vi.fn(async () => undefined) };
      const poster = new AutonomousPoster(
        { chatCompletion: vi.fn().mockRejectedValue(new Error('offline')) } as never,
        {
          enabled: true,
          ranked: async () =>
            mode === 'empty'
              ? []
              : [
                  {
                    title: 'News',
                    link: 'https://example.test',
                    score: 1,
                    matchedTopics: [],
                    matchedTerms: [],
                  },
                ],
        } as never,
        images as never,
        {
          env: { BOT_USERNAME: '@test' },
          auto: { autopostImageRatio: 1 },
          brain: { maxReplyChars: 500 },
        } as never,
        { autopostHistory: history } as never,
        {} as never,
        { reserve: async () => ({ allowed: mode !== 'denied' }) } as never,
      );
      expect(await poster.compose('italian', 'news', { chatId: -1 })).toBeNull();
      expect(images.find).not.toHaveBeenCalled();
      if (mode === 'failed') expect(history.release).toHaveBeenCalledOnce();
    },
  );

  it('applies quiet hours to both repeated hours at the end of summer time and drops excluded terms', () => {
    const quiet = parseQuietHours('23:00', '08:00');
    expect(parseQuietHours('25:32', '07:00')).toBeNull();
    for (const hour of ['00', '01'])
      expect(inQuietHours(quiet, new Date('2026-10-25T' + hour + ':30:00Z'))).toBe(true);
    expect(inQuietHours(quiet, new Date('2026-10-25T07:00:00Z'))).toBe(false);
    expect(
      editorialCandidates(
        [{ title: 'Cinema!' }, { title: 'cinema' }, { title: 'test', summary: 'trading' }],
        ['Trading'],
      ),
    ).toEqual([{ title: 'Cinema!' }]);
  });
});

import { inRollout } from '../src/config/rollout.js';
import { calendarFile, agendaCommand } from '../src/telegram/handlers/commands/agenda.js';
import { dashboardCommand } from '../src/telegram/handlers/commands/dashboard.js';
import { QUOTA_PLANS } from '../src/quota/plans.js';
import { emptyDailyCounters } from '../src/storage/repositories/chatQuota.js';

it('keeps cohort assignment nested, scoped, deterministic and switchable', () => {
  let inside = 0;
  for (let chat = -1; chat >= -1000; chat--) {
    if (inRollout({ ROLLOUT_SPEECH_PERCENT: 5 }, chat, 'speech')) {
      inside++;
      expect(inRollout({ ROLLOUT_SPEECH_PERCENT: 25 }, chat, 'speech')).toBe(true);
    }
    expect(inRollout({ ROLLOUT_SPEECH_PERCENT: 0 }, chat, 'speech')).toBe(false);
  }
  expect(inside).toBeGreaterThan(10);
  expect(inside).toBeLessThan(100);
  expect(inRollout({ ROLLOUT_CHAT_IDS: [-2] }, -1, 'mining')).toBe(false);
  expect(inRollout({ ROLLOUT_SPEECH_PERCENT: 0 }, -1, 'cortex')).toBe(true);
});

it('limits calendar access to the private actor, escapes content and folds long UTF-8 lines', async () => {
  const list = vi.fn();
  const response = await agendaCommand.handle({
    services: { workflows: { list } },
    args: [],
    context: { isGroup: true },
    person: { telegramId: 12 },
  } as never);
  expect(response?.rawText).toContain('privata');
  expect(list).not.toHaveBeenCalled();
  const date = new Date('2026-10-25T13:14:15Z');
  const data = calendarFile({
    id: 'local',
    version: 1,
    nextRunAt: date,
    createdAt: date,
    text: 'Appuntamento\nATTENDEE:abc;' + 'è'.repeat(150),
  }).toString();
  expect(data).not.toContain('\r\nATTENDEE');
  expect(data).toContain('DTSTART:20261025T131415Z');
  expect(data.split('\r\n').every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
});

it('displays effective availability and keeps operational stats restricted to admins', async () => {
  const totals = vi
    .fn()
    .mockResolvedValue({ audioSeconds: 5, failures: 1, attempts: 5, imageCalls: 2 });
  const services = {
    isFreePlan: () => true,
    storage: {
      chats: { get: async () => ({ language: 'italian', isStarted: true, autopost: true }) },
      usage: { chatTotals: totals },
    },
    modes: { getActive: async () => null },
    quota: { getReport: async () => ({ plan: QUOTA_PLANS.free, daily: emptyDailyCounters() }) },
    permissions: { isBotAdminPerson: () => false },
    config: {
      voice: { stt: { ffmpegBin: '/missing', whisperBin: '/missing', whisperModel: '/missing' } },
      auto: { autopostEnabled: true },
    },
    tts: { enabled: false },
    linkMedia: { enabled: false },
    news: { enabled: true },
  };
  const run = (admin: boolean) =>
    dashboardCommand.handle({
      services,
      context: { chatId: -123, isGroupAdmin: admin },
      person: { telegramId: 12 },
    } as never);
  const regular = await run(false);
  expect(regular?.rawText).toContain('piano Free');
  expect(regular?.rawText).toContain('Whisper');
  expect(totals).not.toHaveBeenCalled();
  expect((await run(true))?.rawText).toContain('5 s di audio');
  expect(totals).toHaveBeenCalledWith(-123);
});

import { summarizeTurn } from '../src/storage/repositories/brainDebug.js';
it('never stores raw requests, message bodies, tools arguments or candidates in the debug trace', () => {
  const text = 'private-value';
  const summary = summarizeTurn({
    chatId: -1,
    telegramTopicId: 4,
    scene: { currentTopic: text },
    evaluation: { reason: text },
    plan: {},
    cortex: { toolCalls: [{ tool: 'email', query: text, args: { body: text } }] },
    providerSources: [text],
    candidates: [text],
    retrievedMemories: [{ text }],
    finalText: text,
  } as never);
  expect(JSON.stringify(summary)).not.toContain(text);
  expect(summary).toMatchObject({
    sources: 1,
    memories: 1,
    candidates: 1,
    telegramTopicId: 4,
    cortex: { tools: ['email'] },
  });
});

import { scopedReply } from '../src/telegram/context.js';
it('keeps mailbox content, owner commands and draft tokens out of later reply contexts', () => {
  const read = (text: string, bot: boolean, protectedContent = false) =>
    scopedReply({
      reply_to_message: {
        message_id: 4,
        from: { is_bot: bot },
        text,
        has_protected_content: protectedContent,
      },
    } as never);
  expect(read('/mail@goonersbot bozza address | topic | body', false)).toBeUndefined();
  expect(read('My draft\n/posta conferma example', true)).toBeUndefined();
  expect(read('mailbox body', true, true)).toBeUndefined();
  expect(read('normal reply', true)?.message_id).toBe(4);
});
