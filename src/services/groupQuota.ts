import { randomUUID } from 'node:crypto';
import type { ChatQuotaDoc } from '../domain/entities.js';
import { emptyDailyCounters, emptyHourlyCounters } from '../storage/repositories/chatQuota.js';
import type { Storage } from '../storage/index.js';
import { QUOTA_PLANS, type QuotaPlan, type QuotaPlanId } from '../quota/plans.js';

export type QuotaResource = 'web_search' | 'page_scan' | 'news' | 'image' | 'media' | 'media_bytes';

export type QuotaDenyReason =
  | 'conversation_daily'
  | 'conversation_hourly'
  | 'passive_hourly'
  | 'user_cooldown'
  | 'chat_cooldown'
  | 'user_burst'
  | 'chat_burst'
  | QuotaResource
  | 'llm_tokens';

export interface QuotaDecision {
  allowed: boolean;
  reason?: QuotaDenyReason;
  retryAfterSeconds?: number;
  tokenReservation?: number;
  reservationId?: string;
  exceedsPlan?: boolean;
  thresholdAlert?: 'quota_50' | 'quota_90';
  conversationsLeft?: number;
  totalConversations?: number;
}

export interface GroupQuotaReport {
  plan: QuotaPlan;
  daily: ChatQuotaDoc['daily'];
  hourly: ChatQuotaDoc['hourly'];
  dayKey: string;
  hourKey: string;
}

const TIME_ZONE = 'Europe/Rome';
const MAX_CAS_RETRIES = 12;

/**
 * Group-level operational quotas. A chat has one versioned Mongo document, so a single CAS update
 * can admit a request while updating its day/hour/minute windows and flood state together.
 */
export class GroupQuotaService {
  constructor(
    private readonly storage: Storage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async setPlan(chatId: number, plan: QuotaPlanId): Promise<GroupQuotaReport> {
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
      const current = await this.storage.chatQuota.getOrCreate(chatId);
      const next = cloneQuota(current);
      normalizeWindows(next, this.now());
      next.plan = plan;
      next.version = current.version + 1;
      next.updatedAt = this.now();
      if (await this.storage.chatQuota.compareAndSet(next, current.version))
        return this.toReport(next);
    }
    throw new Error('chat quota plan update contention');
  }

  async getReport(chatId: number): Promise<GroupQuotaReport> {
    const current = await this.storage.chatQuota.getOrCreate(chatId);
    const normalized = cloneQuota(current);
    normalizeWindows(normalized, this.now());
    return this.toReport(normalized);
  }

  async canPassiveReply(chatId: number): Promise<boolean> {
    const report = await this.getReport(chatId);
    return (
      report.daily.conversations < report.plan.conversationDaily &&
      report.hourly.conversations < report.plan.conversationHourly &&
      report.hourly.passiveReplies < report.plan.passiveHourly &&
      report.daily.llmTokens + tokenReservationFor(report.plan) <= report.plan.llmTokensDaily
    );
  }

  async admitConversation(input: {
    chatId: number;
    telegramId: number;
    passive: boolean;
    reserveTokens?: boolean;
  }): Promise<QuotaDecision> {
    return this.mutate(input.chatId, (doc, plan, now) => {
      const userKey = String(input.telegramId);
      const lastUser = doc.lastUserRequestAt[userKey];
      const userCooldownMs = plan.antiFlood.userCooldownSeconds * 1000;
      const chatCooldownMs = plan.antiFlood.chatCooldownSeconds * 1000;
      if (lastUser && now.getTime() - lastUser.getTime() < userCooldownMs) {
        return denied('user_cooldown', remainingSeconds(lastUser, userCooldownMs, now));
      }
      if (
        doc.lastChatRequestAt &&
        now.getTime() - doc.lastChatRequestAt.getTime() < chatCooldownMs
      ) {
        return denied(
          'chat_cooldown',
          remainingSeconds(doc.lastChatRequestAt, chatCooldownMs, now),
        );
      }
      if ((doc.minute.userRequests[userKey] ?? 0) >= plan.antiFlood.userBurstPerMinute) {
        return denied('user_burst', secondsToNextMinute(now));
      }
      if (doc.minute.chatRequests >= plan.antiFlood.chatBurstPerMinute) {
        return denied('chat_burst', secondsToNextMinute(now));
      }
      if (doc.daily.conversations >= plan.conversationDaily) {
        return denied('conversation_daily', secondsToNextWindow(now, false));
      }
      if (doc.hourly.conversations >= plan.conversationHourly) {
        return denied('conversation_hourly', secondsToNextWindow(now, true));
      }
      if (input.passive && doc.hourly.passiveReplies >= plan.passiveHourly) {
        return denied('passive_hourly', secondsToNextWindow(now, true));
      }
      const tokenReservation = input.reserveTokens === false ? 0 : tokenReservationFor(plan);
      if (doc.daily.llmTokens + tokenReservation > plan.llmTokensDaily) {
        return denied('llm_tokens', secondsToNextWindow(now, false));
      }

      doc.daily.conversations += 1;
      doc.daily.llmTokens += tokenReservation;
      doc.hourly.conversations += 1;
      if (input.passive) doc.hourly.passiveReplies += 1;
      doc.minute.chatRequests += 1;
      doc.minute.userRequests[userKey] = (doc.minute.userRequests[userKey] ?? 0) + 1;
      doc.lastChatRequestAt = now;
      doc.lastUserRequestAt[userKey] = now;

      // Threshold warnings: 50% and 90% (10% remaining)
      let thresholdAlert: 'quota_50' | 'quota_90' | undefined;
      const usageRatio = doc.daily.conversations / plan.conversationDaily;
      doc.warnedThresholds ??= {};
      if (usageRatio >= 0.9 && !doc.warnedThresholds.daily90) {
        doc.warnedThresholds.daily90 = true;
        doc.warnedThresholds.daily50 = true;
        thresholdAlert = 'quota_90';
      } else if (usageRatio >= 0.5 && !doc.warnedThresholds.daily50) {
        doc.warnedThresholds.daily50 = true;
        thresholdAlert = 'quota_50';
      }

      return {
        allowed: true,
        ...(tokenReservation > 0
          ? { tokenReservation, reservationId: reserveInWindow(doc, 'tokens', tokenReservation) }
          : {}),
        ...(thresholdAlert
          ? {
              thresholdAlert,
              conversationsLeft: Math.max(0, plan.conversationDaily - doc.daily.conversations),
              totalConversations: plan.conversationDaily,
            }
          : {}),
      };
    });
  }

  async reserve(chatId: number, resource: QuotaResource, amount = 1): Promise<QuotaDecision> {
    if (amount <= 0) return { allowed: true };
    return this.mutate(chatId, (doc, plan, now) => {
      const { counter, limit } = resourceLimit(doc, plan, resource);
      if (counter + amount > limit) {
        return denied(resource, secondsToNextWindow(now, false));
      }
      incrementResource(doc, resource, amount);
      return { allowed: true };
    });
  }

  /** Atomically account one delivered media item and its bytes, so a rejected half cannot burn the
   * other half of the allowance. */
  async reserveMedia(chatId: number, bytes: number): Promise<QuotaDecision> {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return denied('media_bytes');
    return this.mutate(chatId, (doc, plan, now) => {
      if (bytes > plan.mediaBytesDaily) return { ...denied('media_bytes'), exceedsPlan: true };
      const media = resourceLimit(doc, plan, 'media');
      if (media.counter + 1 > media.limit) {
        return denied('media', secondsToNextWindow(now, false));
      }
      const mediaBytes = resourceLimit(doc, plan, 'media_bytes');
      if (mediaBytes.counter + bytes > mediaBytes.limit) {
        return denied('media_bytes', secondsToNextWindow(now, false));
      }
      incrementResource(doc, 'media', 1);
      incrementResource(doc, 'media_bytes', bytes);
      return { allowed: true, reservationId: reserveInWindow(doc, 'media', bytes) };
    });
  }

  /** Cheap non-consuming guard used before an expensive extraction. Final admission remains the
   * atomic reserveMedia call once the exact normalized byte size is known. */
  async canReserveMedia(chatId: number, minimumBytes = 1): Promise<QuotaDecision> {
    if (!Number.isSafeInteger(minimumBytes) || minimumBytes < 0) return denied('media_bytes');
    const report = await this.getReport(chatId);
    if (report.daily.media + 1 > report.plan.mediaDaily) return denied('media');
    if (report.daily.mediaBytes + minimumBytes > report.plan.mediaBytesDaily)
      return denied('media_bytes');
    return { allowed: true };
  }

  /** Roll back a reservation when Telegram definitively rejects the delivery. */
  async releaseMedia(
    chatId: number,
    bytes: number,
    reservationId: string | undefined,
  ): Promise<void> {
    if (!reservationId || !Number.isSafeInteger(bytes) || bytes < 0) return;
    const result = await this.mutate(chatId, (doc) => {
      if (consumeReservation(doc, 'media', bytes, reservationId)) {
        doc.daily.media = Math.max(0, doc.daily.media - 1);
        doc.daily.mediaBytes = Math.max(0, doc.daily.mediaBytes - bytes);
      }
      return { allowed: true };
    });
    if (!result.allowed) throw new Error('media settlement contention');
  }

  /** Late or duplicate receipts cannot change a different window or another turn. */
  async recordLlmTokens(
    chatId: number,
    tokens: number,
    reservedTokens = 0,
    reservationId?: string,
  ): Promise<void> {
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new RangeError('invalid token usage');
    if (!tokens && !reservedTokens) return;
    const result = await this.mutate(chatId, (doc) => {
      if (
        (reservationId || reservedTokens) &&
        !consumeReservation(doc, 'tokens', reservedTokens, reservationId)
      ) {
        return { allowed: true };
      }
      doc.daily.llmTokens = Math.max(0, doc.daily.llmTokens + tokens - reservedTokens);
      return { allowed: true };
    });
    if (!result.allowed) throw new Error('token settlement contention');
  }

  /** Current media allowance status and remaining limits for chat notifications. */
  async getMediaQuotaStatus(chatId: number): Promise<{
    remainingCount: number;
    remainingBytes: number;
    remainingMb: number;
    nearLimit: boolean;
  }> {
    const report = await this.getReport(chatId);
    const remainingCount = Math.max(0, report.plan.mediaDaily - report.daily.media);
    const remainingBytes = Math.max(0, report.plan.mediaBytesDaily - report.daily.mediaBytes);
    const remainingMb = Math.round(remainingBytes / (1024 * 1024));
    const nearLimit = remainingCount <= 3 || remainingBytes <= 300 * 1024 * 1024;
    return { remainingCount, remainingBytes, remainingMb, nearLimit };
  }

  private async mutate(
    chatId: number,
    apply: (doc: ChatQuotaDoc, plan: QuotaPlan, now: Date) => QuotaDecision,
  ): Promise<QuotaDecision> {
    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
      const current = await this.storage.chatQuota.getOrCreate(chatId);
      const next = cloneQuota(current);
      const now = this.now();
      normalizeWindows(next, now);
      const decision = apply(next, QUOTA_PLANS[next.plan], now);
      if (!decision.allowed) return decision;
      next.version = current.version + 1;
      next.updatedAt = now;
      if (await this.storage.chatQuota.compareAndSet(next, current.version)) return decision;
    }
    return denied('chat_burst', 1);
  }

  private toReport(doc: ChatQuotaDoc): GroupQuotaReport {
    return {
      plan: QUOTA_PLANS[doc.plan],
      daily: { ...doc.daily },
      hourly: { ...doc.hourly },
      dayKey: doc.dayKey,
      hourKey: doc.hourKey,
    };
  }
}

function resourceLimit(
  doc: ChatQuotaDoc,
  plan: QuotaPlan,
  resource: QuotaResource,
): { counter: number; limit: number } {
  switch (resource) {
    case 'web_search':
      return { counter: doc.daily.webSearches, limit: plan.webSearchDaily };
    case 'page_scan':
      return { counter: doc.daily.pageScans, limit: plan.pageScanDaily };
    case 'news':
      return { counter: doc.daily.news, limit: plan.newsDaily };
    case 'image':
      return { counter: doc.daily.images, limit: plan.imagesDaily };
    case 'media':
      return { counter: doc.daily.media, limit: plan.mediaDaily };
    case 'media_bytes':
      return { counter: doc.daily.mediaBytes, limit: plan.mediaBytesDaily };
  }
}

function incrementResource(doc: ChatQuotaDoc, resource: QuotaResource, amount: number): void {
  switch (resource) {
    case 'web_search':
      doc.daily.webSearches += amount;
      return;
    case 'page_scan':
      doc.daily.pageScans += amount;
      return;
    case 'news':
      doc.daily.news += amount;
      return;
    case 'image':
      doc.daily.images += amount;
      return;
    case 'media':
      doc.daily.media += amount;
      return;
    case 'media_bytes':
      doc.daily.mediaBytes += amount;
      return;
  }
}

function reserveInWindow(doc: ChatQuotaDoc, kind: 'media' | 'tokens', amount: number) {
  const id = randomUUID();
  (doc.reservations ??= {})[id] = { kind, amount, dayKey: doc.dayKey };
  return id;
}

function consumeReservation(
  doc: ChatQuotaDoc,
  kind: 'media' | 'tokens',
  amount: number,
  id?: string,
) {
  if (!id || !doc.reservations) return false;
  const entry = doc.reservations[id];
  if (!entry || entry.kind !== kind || entry.amount !== amount || entry.dayKey !== doc.dayKey)
    return false;
  delete doc.reservations[id];
  return true;
}

const maxCooldownMs =
  1000 * Math.max(...Object.values(QUOTA_PLANS).map((p) => p.antiFlood.userCooldownSeconds));

function normalizeWindows(doc: ChatQuotaDoc, now: Date): void {
  const dayKey = zonedKey(now, false);
  const hourKey = zonedKey(now, true);
  const minuteKey = `${hourKey}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
  if (doc.dayKey !== dayKey) {
    doc.dayKey = dayKey;
    doc.daily = emptyDailyCounters();
    doc.warnedThresholds = {};
    doc.reservations = {};
  }
  if (doc.hourKey !== hourKey) {
    doc.hourKey = hourKey;
    doc.hourly = emptyHourlyCounters();
  }
  if (doc.minuteKey !== minuteKey) {
    doc.minuteKey = minuteKey;
    doc.minute = { chatRequests: 0, userRequests: {} };
    for (const [user, at] of Object.entries(doc.lastUserRequestAt)) {
      if (now.getTime() - at.getTime() >= maxCooldownMs) delete doc.lastUserRequestAt[user];
    }
  }
}

// Reuse ICU data on the hot path. Rome's offset is always a whole number of hours.
const civilClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});
function zonedKey(now: Date, includeHour: boolean): string {
  const parts = civilClock.formatToParts(now);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '00';
  const date = `${read('year')}-${read('month')}-${read('day')}`;
  if (!includeHour) return date;
  const hour = read('hour');
  // Keep the legacy key except for the second 02:00 when clocks move back.
  const repeated =
    hour === '02' &&
    civilClock.format(new Date(now.getTime() - 3600000)) === civilClock.format(now);
  return date + '-' + hour + (repeated ? '-repeat' : '');
}

function cloneQuota(doc: ChatQuotaDoc): ChatQuotaDoc {
  return {
    ...doc,
    daily: { ...doc.daily },
    hourly: { ...doc.hourly },
    minute: { chatRequests: doc.minute.chatRequests, userRequests: { ...doc.minute.userRequests } },
    lastUserRequestAt: { ...doc.lastUserRequestAt },
    reservations: { ...doc.reservations },
    warnedThresholds: { ...doc.warnedThresholds },
  };
}

function denied(reason: QuotaDenyReason, retryAfterSeconds?: number): QuotaDecision {
  return {
    allowed: false,
    reason,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

function remainingSeconds(last: Date, cooldownMs: number, now: Date): number {
  return Math.max(1, Math.ceil((cooldownMs - (now.getTime() - last.getTime())) / 1000));
}

function secondsToNextMinute(now: Date): number {
  return Math.max(1, 60 - now.getUTCSeconds());
}

/**
 * Return the real elapsed seconds until the persisted Rome day/hour key changes. Looking for the
 * key boundary instead of adding a fixed hour/day keeps the timer correct across DST transitions.
 */
export function secondsToNextWindow(now: Date, hourly: boolean): number {
  const currentKey = zonedKey(now, hourly);
  const start = now.getTime();
  let low = start;
  let high = start + (hourly ? 3 : 27) * 60 * 60 * 1000;
  while (zonedKey(new Date(high), hourly) === currentKey) {
    high += (hourly ? 3 : 27) * 60 * 60 * 1000;
  }
  while (high - low > 1) {
    const midpoint = Math.floor((low + high) / 2);
    if (zonedKey(new Date(midpoint), hourly) === currentKey) low = midpoint;
    else high = midpoint;
  }
  return Math.max(1, Math.ceil((high - start) / 1_000));
}

function tokenReservationFor(plan: QuotaPlan): number {
  return Math.max(1, Math.floor(plan.llmTokensDaily / plan.conversationDaily));
}
