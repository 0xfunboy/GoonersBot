import { type Db, ObjectId } from 'mongodb';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CompanionTaskRepository,
  createRequestContract,
  type CompanionTask,
  type TaskClaim,
} from '../src/companion/tasks/index.js';
import {
  ClarificationCapacityError,
  QUESTION_LIFETIME_MS,
} from '../src/companion/tasks/repository.js';
import { useIsolatedMongo } from './isolatedMongo.js';

const scope = { actorTelegramId: 10, chatId: -21, threadId: 3 };
function input(key: string, chatId = scope.chatId, actorTelegramId = scope.actorTelegramId) {
  return {
    key,
    payload: {},
    replaySafe: true,
    contract: createRequestContract({ ...scope, chatId, actorTelegramId, goal: 'test' }),
  };
}
function question(key: string, chatId?: number, actor?: number) {
  return { ...input(key, chatId, actor), payload: { pending: { prompt: 'Quando?' } } };
}
function claimOf(t: CompanionTask): TaskClaim {
  return { id: t.id, ownerId: t.ownerId!, fence: t.fence, version: t.version };
}

describe.skipIf(!process.env['GOONEURO_TEST_MONGOD'])(
  'task isolation across admission, pause and recovery',
  () => {
    const getDb = useIsolatedMongo();
    let db: Db;
    let tasks: CompanionTaskRepository;
    beforeEach(async () => {
      db = getDb();
      await db.collection('companion_tasks').deleteMany({});
      await CompanionTaskRepository.ensureIndexes(db);
      tasks = new CompanionTaskRepository(db);
    });

    it('keeps abandoned questions out of the runnable backlog and expires only unanswered questions', async () => {
      for (let i = 0; i < 100; i++) {
        const row = await tasks.enqueue(question('question-' + i, -100 - i));
        expect(row.status).toBe('waiting_for_user');
        expect(row.attempts).toBe(0);
      }
      const job = await tasks.enqueue(input('new-chat'), 1);
      expect((await tasks.claim('worker', 60_000))?.id).toBe(job.id);
      await expect(tasks.enqueue(input('busy'), 1)).rejects.toThrow('queue is full');
      const due = new Date(Date.now() + QUESTION_LIFETIME_MS + 60_000);
      await db
        .collection('companion_tasks')
        .updateOne({ id: job.id }, { $set: { status: 'waiting_for_schedule', resumeAt: due } });
      expect(await tasks.recoverExpired(new Date(+due - 30_000))).toBe(100);
      expect(
        await db.collection('companion_tasks').countDocuments({
          status: 'cancelled',
          reason: 'clarification_expired',
          terminalAt: { $exists: true },
          payload: {},
        }),
      ).toBe(100);
      expect((await tasks.getById(job.id))?.status).toBe('waiting_for_schedule');
    });
    it('admits new work even after 100 older unreserved user waits', async () => {
      const first = await tasks.enqueue(input('legacy'));
      const template = first;
      await db.collection('companion_tasks').deleteOne({ id: first.id });
      await db.collection('companion_tasks').insertMany(
        Array.from({ length: 100 }, (_, i) => ({
          ...template,
          _id: new ObjectId(),
          id: 'old' + i,
          key: 'old' + i,
          status: 'waiting_for_user',
        })),
      );
      expect((await tasks.enqueue(input('unrelated', -42))).status).toBe('queued');
    });
    it('limits concurrent clarification admission per actor and chat and releases cancelled slots', async () => {
      const contenders = Array.from({ length: 12 }, (_, i) =>
        new CompanionTaskRepository(db).enqueue(question('q' + i)),
      );
      const outcomes = await Promise.allSettled(contenders);
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(4);
      for (const result of outcomes)
        if (result.status === 'rejected')
          expect(result.reason).toBeInstanceOf(ClarificationCapacityError);
      const first = (await tasks.listVisible(scope))[0]!;
      expect((await tasks.enqueue(question(first.key))).id).toBe(first.id);
      await tasks.control({
        taskId: first.id,
        scope,
        expectedVersion: first.version,
        action: 'cancel',
      });
      await tasks.enqueue(question('replacement'));
      for (let i = 0; i < 28; i++)
        await tasks.enqueue(question('other' + i, scope.chatId, 200 + i));
      await expect(tasks.enqueue(question('blocked', scope.chatId, 1000))).rejects.toBeInstanceOf(
        ClarificationCapacityError,
      );
      expect((await tasks.enqueue(question('different-chat', -40))).status).toBe(
        'waiting_for_user',
      );
    });
    it('allows only one of concurrent pause and beginEffect and never loses a pending receipt', async () => {
      for (let n = 0; n < 6; n++) {
        const row = await tasks.enqueue(input('race' + n));
        const claim = claimOf((await tasks.claim('worker', 60_000))!);
        const event = {
          taskId: row.id,
          scope,
          expectedVersion: row.version,
          action: 'pause' as const,
        };
        const [effect, paused] = await Promise.all([
          tasks.beginEffect(claim, 'delivery'),
          tasks.control(event),
        ]);
        expect(effect).toBe(!paused);
        if (effect) {
          expect(await tasks.control(event)).toBeNull();
          expect(await tasks.confirmEffect(claim, 'delivery', { message: 91 })).toBe(true);
        }
        const stopped = paused ?? (await tasks.control(event));
        expect(stopped?.status).toBe('waiting_for_user');
        const resumed = await tasks.control({
          ...event,
          expectedVersion: stopped!.version,
          action: 'resume',
        });
        expect(resumed?.status).toBe('queued');
        const next = claimOf((await tasks.claim('worker-2', 60_000))!);
        if (effect) {
          expect(resumed!.effects[0]?.receipt).toEqual({ message: 91 });
          expect(await tasks.beginEffect(next, 'delivery')).toBe(false);
        }
        expect(await tasks.finish(next, { status: 'completed', summary: 'ok' })).toBe(true);
      }
    });
    it('quarantines older pauses with an ambiguous delivery without reissuing them', async () => {
      const row = await tasks.enqueue(input('old-pause'));
      const claim = claimOf((await tasks.claim('worker', 60_000))!);
      await tasks.beginEffect(claim, 'delivery');
      await db.collection('companion_tasks').updateOne(
        { id: row.id },
        {
          $set: { status: 'waiting_for_user', ownerId: null, leaseUntil: null, startedAt: null },
        },
      );
      expect(await tasks.recoverExpired()).toBe(1);
      expect(await tasks.getById(row.id)).toMatchObject({
        status: 'delivery_unknown',
        reason: 'paused_with_pending_effect',
      });
      expect(await tasks.claim('restarted', 60000)).toBeNull();
    });
    it('charges at most the last lease rather than downtime and keeps the checkpoint and deadline', async () => {
      const request = input('interrupt');
      const now = new Date();
      request.contract.deadline = new Date(+now + 30000).toISOString();
      await tasks.enqueue(request);
      const claim = claimOf((await tasks.claim('worker', 10000, now))!);
      expect(await tasks.checkpoint(claim, 'step', { pages: 3 })).toBe(true);
      const later = new Date(+now + 1200000);
      const restarted = new CompanionTaskRepository(db);
      expect(await restarted.recoverExpired(later)).toBe(1);
      const next = await restarted.claim('next', 60000, later);
      expect(next?.consumedMs).toBe(10000);
      expect(next?.checkpoints[0]?.value).toEqual({ pages: 3 });
      expect(next?.contract.deadline).toBe(request.contract.deadline);
    });
    it('rejects late answers even before a cleanup cycle, and frees slots after successful resolution', async () => {
      const row = await tasks.enqueue(question('late'));
      await db
        .collection('companion_tasks')
        .updateOne(
          { id: row.id },
          { $set: { createdAt: new Date(Date.now() - QUESTION_LIFETIME_MS - 1) } },
        );
      expect(
        await tasks.resolveClarification({ taskId: row.id, expectedVersion: 1, scope }),
      ).toBeNull();
      await tasks.recoverExpired();
      const next = await tasks.enqueue(question('ok'));
      expect(
        (
          await tasks.resolveClarification({
            taskId: next.id,
            scope,
            expectedVersion: next.version,
          })
        )?.status,
      ).toBe('completed');
      for (let i = 0; i < 4; i++) await tasks.enqueue(question('more-' + i));
    });
  },
);
