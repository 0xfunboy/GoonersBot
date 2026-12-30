import { describe, expect, it } from 'vitest';
import type { ChatQuotaDoc } from '../src/domain/entities.js';
import { GroupQuotaService } from '../src/services/groupQuota.js';
import { emptyQuota } from '../src/storage/repositories/chatQuota.js';
import { fakeStorage } from './helpers.js';

function quotaService(now: () => Date = () => new Date()) {
  let doc: ChatQuotaDoc | undefined;
  const storage = fakeStorage({
    chatQuota: {
      async getOrCreate(chatId: number) {
        doc ??= emptyQuota(chatId, 'free', new Date());
        return doc;
      },
      async compareAndSet(next: ChatQuotaDoc, expectedVersion: number) {
        if (!doc || doc.version !== expectedVersion) return false;
        doc = next;
        return true;
      },
    },
  });
  return { service: new GroupQuotaService(storage, now), getDoc: () => doc };
}

describe('GroupQuotaService', () => {
  it('defaults groups to the free plan and exposes its limits', async () => {
    const { service } = quotaService();
    const report = await service.getReport(-100);
    expect(report.plan.id).toBe('free');
    expect(report.plan.conversationDaily).toBe(12);
    expect(report.plan.imagesDaily).toBe(1);
    expect(report.plan.mediaBytesDaily).toBe(100 * 1024 * 1024);
  });

  it('enforces the free image cap durably', async () => {
    const { service } = quotaService();
    for (let n = 0; n < 1; n += 1) {
      expect((await service.reserve(-100, 'image')).allowed).toBe(true);
    }
    const denied = await service.reserve(-100, 'image');
    expect(denied).toMatchObject({ allowed: false, reason: 'image' });
  });

  it('reserves a media item and its bytes atomically', async () => {
    const { service, getDoc } = quotaService();
    expect(await service.reserveMedia(-100, 40 * 1024 * 1024)).toMatchObject({ allowed: true });
    expect(getDoc()?.daily.media).toBe(1);
    expect(getDoc()?.daily.mediaBytes).toBe(40 * 1024 * 1024);

    expect(await service.reserveMedia(-100, 70 * 1024 * 1024)).toMatchObject({
      allowed: false,
      reason: 'media_bytes',
    });
    expect(getDoc()?.daily.media).toBe(1);
    expect(getDoc()?.daily.mediaBytes).toBe(40 * 1024 * 1024);
  });

  it('preflights without consuming and rolls a failed delivery reservation back', async () => {
    const { service } = quotaService();
    expect(await service.canReserveMedia(-100, 1024)).toMatchObject({ allowed: true });
    const hold = await service.reserveMedia(-100, 1024);
    expect(hold).toMatchObject({ allowed: true });
    await service.releaseMedia(-100, 1024, hold.reservationId);
    const report = await service.getReport(-100);
    expect(report.daily.media).toBe(0);
    expect(report.daily.mediaBytes).toBe(0);
  });

  it('applies anti-flood before a second immediate request from the same user', async () => {
    const { service } = quotaService();
    expect(
      await service.admitConversation({ chatId: -100, telegramId: 42, passive: false }),
    ).toMatchObject({
      allowed: true,
    });
    expect(
      await service.admitConversation({ chatId: -100, telegramId: 42, passive: false }),
    ).toMatchObject({
      allowed: false,
      reason: 'user_cooldown',
    });
  });

  it('changes the entire policy through one plan assignment', async () => {
    const { service } = quotaService();
    const report = await service.setPlan(-100, 'pro');
    expect(report.plan.conversationDaily).toBe(500);
    expect(report.plan.conversationHourly).toBe(120);
    expect(report.plan.llmTokensDaily).toBe(10_000_000);
    expect(report.plan.webSearchDaily).toBe(150);
    expect(report.plan.imagesDaily).toBe(100);
  });

  it('blocks passive replies after the plan-specific hourly allowance', async () => {
    const { service, getDoc } = quotaService();
    await service.admitConversation({ chatId: -100, telegramId: 1, passive: false });
    const doc = getDoc();
    if (!doc) throw new Error('quota document missing');
    doc.hourly.passiveReplies = 0;
    expect(await service.canPassiveReply(-100)).toBe(false);
  });

  it('reports the real number of seconds until an hourly reset', async () => {
    // 12:34:20 Europe/Rome in summer; the next hourly key starts in 25m40s.
    const fixed = new Date('2026-07-28T10:34:20.000Z');
    const { service, getDoc } = quotaService(() => fixed);
    await service.setPlan(-100, 'pro');
    const doc = getDoc();
    if (!doc) throw new Error('quota document missing');
    doc.hourly.conversations = 120;
    const decision = await service.admitConversation({
      chatId: -100,
      telegramId: 42,
      passive: false,
    });
    expect(decision).toMatchObject({
      allowed: false,
      reason: 'conversation_hourly',
      retryAfterSeconds: 1_540,
    });
  });

  it('reports the daily Rome reset instead of a zero-second retry', async () => {
    // 23:23:30 Europe/Rome in summer; midnight is 36m30s away.
    const fixed = new Date('2026-07-28T21:23:30.000Z');
    const { service, getDoc } = quotaService(() => fixed);
    await service.setPlan(-100, 'pro');
    const doc = getDoc();
    if (!doc) throw new Error('quota document missing');
    doc.daily.conversations = 500;
    const decision = await service.admitConversation({
      chatId: -100,
      telegramId: 42,
      passive: false,
    });
    expect(decision).toMatchObject({
      allowed: false,
      reason: 'conversation_daily',
      retryAfterSeconds: 2_190,
    });
  });

  it('triggers in-character threshold alerts at 50% and 90% of daily quota', async () => {
    const { service, getDoc } = quotaService();
    await service.setPlan(-100, 'pro'); // 500 daily conversations, 0 cooldown
    const doc = getDoc();
    if (!doc) throw new Error('quota document missing');

    // Set conversations to 249 (just under 50%)
    doc.daily.conversations = 249;
    const decision1 = await service.admitConversation({
      chatId: -100,
      telegramId: 42,
      passive: false,
    });
    expect(decision1.allowed).toBe(true);
    // After admit: 250 / 500 = 50%
    expect(decision1.thresholdAlert).toBe('quota_50');

    // Next message should NOT trigger 50% again
    const decision2 = await service.admitConversation({
      chatId: -100,
      telegramId: 43,
      passive: false,
    });
    expect(decision2.allowed).toBe(true);
    expect(decision2.thresholdAlert).toBeUndefined();

    // Now advance to 449 (just under 90% = 450)
    getDoc()!.daily.conversations = 449;
    const decision3 = await service.admitConversation({
      chatId: -100,
      telegramId: 44,
      passive: false,
    });
    // 450 / 500 = 90% -> crosses 90%!
    expect(decision3.allowed).toBe(true);
    expect(decision3.thresholdAlert).toBe('quota_90');
    expect(decision3.conversationsLeft).toBe(50);
  });

  it('detects near-limit media quota when <= 3 videos or <= 300MB remaining', async () => {
    const { service, getDoc } = quotaService();
    await service.setPlan(-100, 'pro'); // 80 media items, 5000MB
    const doc = getDoc();
    if (!doc) throw new Error('quota document missing');

    // Set media to 78 (2 remaining <= 3)
    doc.daily.media = 78;
    const status1 = await service.getMediaQuotaStatus(-100);
    expect(status1.nearLimit).toBe(true);
    expect(status1.remainingCount).toBe(2);

    // Reset media to 10, but consume 4800MB (200MB remaining <= 300MB)
    doc.daily.media = 10;
    doc.daily.mediaBytes = 4800 * 1024 * 1024;
    const status2 = await service.getMediaQuotaStatus(-100);
    expect(status2.nearLimit).toBe(true);
    expect(status2.remainingMb).toBeLessThanOrEqual(200);
  });
});

describe('reservation ownership and window boundaries', () => {
  it.each(['2026-03-28T22:59:59.900Z', '2026-10-24T21:59:59.900Z'])(
    'ignores a late release at local midnight %s',
    async (date) => {
      let now = new Date(date);
      const { service } = quotaService(() => now);
      const old = await service.reserveMedia(-100, 700);
      now = new Date(now.getTime() + 200);
      const current = await service.reserveMedia(-100, 700);
      expect(old.reservationId).not.toBe(current.reservationId);
      await service.releaseMedia(-100, 700, old.reservationId);
      expect((await service.getReport(-100)).daily).toMatchObject({ media: 1, mediaBytes: 700 });
      await service.releaseMedia(-100, 700, current.reservationId);
      await service.reserveMedia(-100, 350);
      await service.releaseMedia(-100, 700, current.reservationId);
      expect((await service.getReport(-100)).daily).toMatchObject({ media: 1, mediaBytes: 350 });
    },
  );

  it.each(['2026-03-29T00:59:59.900Z', '2026-10-25T00:59:59.900Z', '2026-03-29T10:14:59.900Z'])(
    'keeps elapsed cooldown across %s',
    async (date) => {
      let now = new Date(date);
      const { service } = quotaService(() => now);
      const req = { chatId: -100, telegramId: 42, passive: false };
      const admitted = await service.admitConversation(req);
      now = new Date(now.getTime() + 200);
      expect(await service.admitConversation(req)).toMatchObject({
        allowed: false,
        reason: 'user_cooldown',
      });
      await service.recordLlmTokens(-100, 120, admitted.tokenReservation, admitted.reservationId);
      await service.recordLlmTokens(-100, 120, admitted.tokenReservation, admitted.reservationId);
      expect((await service.getReport(-100)).daily.llmTokens).toBe(120);
    },
  );

  it('distinguishes a permanent oversize file from temporary exhaustion', async () => {
    const { service } = quotaService();
    expect(await service.reserveMedia(-100, 101 * 1024 * 1024)).toMatchObject({
      allowed: false,
      exceedsPlan: true,
    });
  });
});
