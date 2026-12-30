/**
 * Deterministic mixed workload. The default uses a simulated 24h clock, not a soak.
 * --realtime uses real 60s intervals and runs for 24 hours in dedicated staging.
 */
import { strict as assert } from 'node:assert';
import { setTimeout as delay } from 'node:timers/promises';
import { ConversationExecutor } from '../src/companion/ingress/executor.js';
import { GroupQuotaService } from '../src/services/groupQuota.js';
import { emptyQuota } from '../src/storage/repositories/chatQuota.js';
import type { Storage } from '../src/storage/index.js';
import type { ChatQuotaDoc } from '../src/domain/entities.js';
import { DeliveryJournal } from '../src/telegram/delivery.js';
import {
  currentModelAttempts,
  runWithGroupPlan,
  startModelAttempt,
} from '../src/providers/llm/requestContext.js';

const realtime = process.argv.includes('--realtime');
const started = Date.now();
let clock = realtime ? started : Date.parse('2026-10-24T11:00:00Z');
const ledger = new Map<number, ChatQuotaDoc>();
const storage = {
  chatQuota: {
    async getOrCreate(chatId: number) {
      return ledger.get(chatId) ?? emptyQuota(chatId, 'vip', new Date(clock));
    },
    async compareAndSet(row: ChatQuotaDoc, version: number) {
      if ((ledger.get(row.chatId)?.version ?? 0) !== version) return false;
      ledger.set(row.chatId, row);
      return true;
    },
  },
} as unknown as Storage;
const quota = new GroupQuotaService(storage, () => new Date(clock));
const executor = new ConversationExecutor(4, 64);
const delivered = new Set<number>();
const latencies: number[] = [];
let partial = 0;
let admitted = 0;
let denied = 0;
let resets = 0;
let peak = 0;
for (let minute = 0; minute < 1440; minute++) {
  if (realtime) await delay(Math.max(0, started + minute * 60_000 - Date.now()));
  const start = performance.now();
  await Promise.all(
    Array.from({ length: 8 }, (_, idx) => {
      const chatId = -1 - (idx % 4);
      const id = minute * 8 + idx;
      return executor.enqueue('chat:' + chatId + ':' + (idx % 2), async () => {
        const decision = await quota.admitConversation({
          chatId,
          telegramId: idx + 1,
          passive: false,
        });
        if (!decision.allowed) {
          denied++;
          return;
        }
        admitted++;
        const journal = new DeliveryJournal();
        await runWithGroupPlan(
          'vip',
          async () => {
            startModelAttempt('cortex', 'fixture', 'decision', 1000).finish('ok', 'decision');
            if (id % 7 === 0)
              startModelAttempt('chat', 'fixture', 'answer', 1000).finish('timeout');
            startModelAttempt('chat', 'fixture', 'answer', 1000).finish('ok', 'answer');
            assert.equal(currentModelAttempts().length, id % 7 === 0 ? 3 : 2);
          },
          { chatId },
        );
        await journal.attempt('text', async () => {
          assert(!delivered.has(id));
          delivered.add(id);
          return { message_id: id + 1 };
        });
        if (id % 3 === 0) {
          const hold = await quota.reserveMedia(chatId, 512);
          if (hold.allowed) {
            await journal.attempt('file', async () => {
              if (id % 9 === 0) throw { error_code: 400 };
              return { message_id: id + 1_000_000 };
            });
            if (journal.partial) {
              partial++;
              await quota.releaseMedia(chatId, 512, hold.reservationId);
              await quota.releaseMedia(chatId, 512, hold.reservationId);
            }
          }
        }
        await quota.recordLlmTokens(chatId, 64, decision.tokenReservation, decision.reservationId);
        assert.equal(currentModelAttempts().length, 0);
        latencies.push(performance.now() - start);
      });
    }),
  );
  const time = new Date(clock);
  clock += 60_000;
  if (time.getUTCHours() !== new Date(clock).getUTCHours()) {
    for (const [id, doc] of ledger) {
      assert.equal(doc.daily.media * 512, doc.daily.mediaBytes);
      const report = await quota.getReport(id);
      if (report.dayKey !== doc.dayKey) {
        resets++;
        assert.equal(report.daily.llmTokens, 0);
      }
      assert(!Object.values(doc.reservations ?? {}).some((entry) => entry.kind === 'tokens'));
    }
    peak = Math.max(peak, process.memoryUsage().rss);
  }
}
await executor.drain(5000);
assert.equal(admitted, delivered.size);
assert(admitted >= 1000 && partial > 0);
latencies.sort((a, b) => a - b);
process.stdout.write(
  JSON.stringify({
    clock: realtime ? 'real' : 'simulated',
    minutes: 1440,
    admitted,
    denied,
    partial,
    resets,
    uniqueReceipts: delivered.size,
    executorP95Ms: latencies[Math.floor(latencies.length * 0.95)],
    rssPeakMiB: Math.round(peak / 1048576),
    elapsedMs: Date.now() - started,
  }) + '\n',
);
