import { useIsolatedMongo } from './isolatedMongo.js';
import { beforeAll, describe, it, expect, vi } from 'vitest';
import type { Db } from 'mongodb';
import { inspectIdentityMigration } from '../src/storage/identityMigration.js';
import { ChatMembersRepo } from '../src/storage/repositories/chatMembers.js';
import { UsageRepo } from '../src/storage/repositories/usage.js';
import { KnowledgeRepo } from '../src/storage/repositories/knowledge.js';
import { MemoryItemsRepo } from '../src/storage/repositories/memoryItems.js';
import { backfillEmbeddings } from '../src/rag/backfill.js';
import { UsersRepo } from '../src/storage/repositories/users.js';
import { TermsRepo } from '../src/storage/repositories/terms.js';
import { MessagesRepo } from '../src/storage/repositories/messages.js';
import { ParoliereRepository } from '../src/games/paroliere/repository.js';
import { ParoliereService } from '../src/games/paroliere/service.js';
import { CruciverbaRepository } from '../src/games/cruciverba/repository.js';
import { CruciverbaService } from '../src/games/cruciverba/service.js';
import { runMemoryMiningJob } from '../src/jobs/memoryMiningJob.js';
import { MemoryPrivacyGuard } from '../src/companion/memory/privacy.js';
import { MongoSocialProfileStore } from '../src/social/mongoStore.js';
import { TermsService } from '../src/services/terms.js';
import { Storage } from '../src/storage/index.js';
import type { AppConfig } from '../src/config/index.js';
import type { LoreEngine } from '../src/memory/loreEngine.js';
import type { SocialLearningPipeline } from '../src/social/pipeline.js';
import { ChatsRepo } from '../src/storage/repositories/chats.js';
import { JobsRepo } from '../src/storage/repositories/jobs.js';

// Explicit opt-in. Never use an existing server URI or application configuration.
const binary = process.env['GOONEURO_TEST_MONGOD'];
describe.skipIf(!binary)('disposable Mongo, identity, game events and mining receipts', () => {
  const getDb = useIsolatedMongo();
  let db: Db;
  const a = { telegramId: 42, userHandle: '@a' };
  const b = { telegramId: 43, userHandle: '@b' };
  beforeAll(async () => {
    db = getDb();
    await UsersRepo.ensureIndexes(db);
    await TermsRepo.ensureIndexes(db);
    for (const p of [a, b]) await new TermsRepo(db).accept(p.userHandle, p.telegramId);
  }, 15000);
  it('keeps acceptance on rename and refuses to transfer an old name', async () => {
    const users = new UsersRepo(db);
    const consent = new TermsRepo(db);
    expect(await users.upsertFromPerson(a)).toBe('@a');
    expect(await users.upsertFromPerson({ ...a, userHandle: '@renamed' })).toBe('@renamed');
    expect(await users.upsertFromPerson({ telegramId: 55, userHandle: '@A' })).toBe('@id55');
    expect(await users.findByHandle('@a')).toBeNull();
    expect(await users.getByTelegramId(42)).toMatchObject({ handle: '@renamed' });
    await consent.accept('@renamed', 42);
    expect(await consent.revision(42)).toBe(1);
    expect(await consent.hasAccepted(42)).toBe(true);
    expect(await consent.hasAccepted(55)).toBe(false);
    expect(await users.listAliasesByTelegramId(55)).toEqual(['@id55']);
    await consent.decline('@A', 55);
    await expect(consent.accept('@A', 55)).rejects.toThrow('blocked');
    expect(await consent.hasAccepted(42)).toBe(true);
    await consent.completeErasure(55, 1, ['@id55']);
    await consent.accept('@A', 55);
    expect(await consent.revision(55)).toBe(2);
  });

  it('atomically commits moves and points across topics, duplicate delivery, contention and restart', async () => {
    const repo = new ParoliereRepository(db);
    await repo.ensureIndexes();
    const game = new ParoliereService(repo);
    const round = await game.forTopic(8, 100, a.telegramId).startRound(-4, a);
    await game.forTopic(9, 101, a.telegramId).startRound(-4, a);
    round.game.normalizedWord = round.game.word = 'TAVERNELLO';
    await repo.scoped({ topicId: 8 }).saveGame(round.game);
    await Promise.all(
      ['T', 'L'].map((letter, i) => game.forTopic(8, 102 + i, b.telegramId).guess(-4, b, letter)),
    );
    const resumed = new ParoliereService(new ParoliereRepository(db));
    await resumed.forTopic(8, 102, b.telegramId).guess(-4, b, 'V');
    expect((await resumed.forTopic(8).getActiveGame(-4))?.triedLetters.sort()).toEqual(['L', 'T']);
    expect((await resumed.forTopic(9).getActiveGame(-4))?.triedLetters).toEqual([]);
    expect((await repo.scoped({ topicId: 8 }).getLeaderboard(-4))[0]?.totalPoints).toBe(3);
    await repo.eraseActor(b.telegramId, ['@b']);
    expect(await repo.scoped({ topicId: 8 }).getLeaderboard(-4)).toEqual([]);
  });

  it('erases solved-by data and derived scores in a crossword', async () => {
    const repo = new CruciverbaRepository(db);
    await repo.ensureIndexes();
    const game = new CruciverbaService(repo);
    const round = await game.forTopic(5, 105, 42).startRound(-5, a);
    const word = round.game.words[0]!;
    await game.forTopic(5, 106, 43).guess(-5, b, word.word);
    const topic = repo.scoped({ topicId: 5 });
    expect(await topic.pointsFor(-5, 43)).toBe(word.word.length);
    await repo.eraseActor(43, ['@b']);
    expect(await topic.pointsFor(-5, 43)).toBe(0);
    expect((await topic.getActiveGame(-5))?.words[0]?.solvedBy).toBe('giocatore');
  });

  it('allows a late message once per projection and excludes revoked sources', async () => {
    const chatId = -222;
    const terms = new TermsRepo(db);
    const messages = new MessagesRepo(db, 100, 30, terms);
    await messages.ensureIndexes();
    await db.collection('chats').insertOne({
      chatId,
      isStarted: true,
      language: 'italian',
      telegramMembershipStatus: 'member',
    });
    const storage = {
      messages,
      terms,
      chats: new ChatsRepo(db),
      jobs: new JobsRepo(db),
    } as unknown as Storage;
    const config = {
      env: {
        MEMORY_MINING_ENABLED: true,
        MAX_STORED_MESSAGES_PER_CHAT: 100,
        MEMORY_MINING_BATCH_MESSAGES: 20,
        MEMORY_MINING_CONTEXT_MESSAGES: 30,
      },
      miningLlm: { model: 'fake' },
    } as AppConfig;
    const mine = vi
      .fn()
      .mockResolvedValue({ stored: 0, reinforced: 0, updated: 0, expired: 0, candidates: 0 });
    const learn = vi
      .fn()
      .mockResolvedValue({ proposed: 0, accepted: 0, rejected: 0, degraded: false });
    const run = (backfill = false) =>
      runMemoryMiningJob(
        storage,
        { mineAndStore: mine } as unknown as LoreEngine,
        config,
        { learn } as unknown as SocialLearningPipeline,
        [chatId],
        { backfill },
      );
    const add = (id: number) =>
      messages.add(
        chatId,
        a.userHandle,
        false,
        { timestamp: new Date(), messageText: 'text' },
        { messageId: id, telegramId: a.telegramId },
      );
    await add(101);
    config.env.MEMORY_MINING_ENABLED = false;
    await run(true);
    expect(mine).not.toHaveBeenCalled();
    config.env.MEMORY_MINING_ENABLED = true;
    await run(true);
    await add(100);
    await run();
    await add(101);
    await run();
    await add(103);
    await terms.decline(a.userHandle, a.telegramId);
    await run();
    expect(mine.mock.calls.map((c) => c[0].eligibleSourceMessageIds)).toEqual([[101], [100]]);
    expect(learn.mock.calls.map((c) => c[0].eligibleSourceMessageIds)).toEqual([[101], [100]]);
  });
  it('reports grants by position, carries unambiguous records once and respects later refusals', async () => {
    const now = new Date();
    const handles = ['@admin', '@recycled', '@previous', '@latest'];
    const ids = [201, 202, 203, 203];
    for (const [i, handle] of handles.entries()) {
      await db.collection('users').insertOne({ handle, telegramId: ids[i] });
      await db
        .collection('chat_members')
        .insertOne({ chatId: -99, handle, telegramId: i === 1 ? 401 : ids[i] });
      await db
        .collection('terms_acceptance')
        .insertOne({ handle, accepted: i !== 2, declined: i === 2, updatedAt: now });
    }
    await db.collection('bans').insertOne({ handle: '@admin', bannedAt: now, bannedUntil: null });
    const options = { admins: ['@admin', '@recycled'], allowed: ['@latest'] };
    const before = await db.collection('actor_consent').countDocuments();
    const result = await inspectIdentityMigration(db, options);
    expect(result.candidates.map((c) => c.candidateId)).toEqual([201, null, 203]);
    expect(result.stats.insertedConsents).toBe(0);
    expect(await db.collection('actor_consent').countDocuments()).toBe(before);
    const apply = () =>
      inspectIdentityMigration(db, { ...options, applyConsents: true, applyBans: true });
    expect((await apply()).stats).toMatchObject({ insertedConsents: 2, insertedBans: 1 });
    const terms = new TermsRepo(db);
    expect(await terms.hasAccepted(201)).toBe(true);
    expect(await terms.hasDeclined(203)).toBe(true);
    expect(await terms.hasAccepted(202)).toBe(false);
    await terms.decline('@admin', 201);
    expect((await apply()).stats).toMatchObject({ insertedConsents: 0, insertedBans: 0 });
    expect(await terms.hasDeclined(201)).toBe(true);
  });

  it('imports current counters once across a rename, preserving the stricter limit', async () => {
    const usage = new UsageRepo(db, 1_000);
    await UsageRepo.ensureIndexes(db);
    await db.collection('usage').insertMany([
      { handle: '@old', usage: 30, lastReset: new Date(), limit: 150 },
      { handle: '@new', usage: 40, lastReset: new Date(), limit: 120 },
      { handle: '@older', usage: 500, lastReset: new Date('2020-01-02'), limit: 250 },
    ]);
    const aliases = async () => ['@old', '@new', '@older'];
    await Promise.all([
      usage.ensureAndMaybeReset('telegram:42', aliases),
      usage.ensureAndMaybeReset('telegram:42', aliases),
    ]);
    expect(await usage.getReport('telegram:42')).toMatchObject({ usage: 70, limit: 120 });
    expect(await usage.getUsage('telegram:43')).toBe(0);
  });

  it('resumes stable presence after a full batch and aggregates renamed users', async () => {
    const repo = new ChatMembersRepo(db);
    const id = -224;
    await db.collection('chat_members').insertMany(
      Array.from({ length: 101 }, (_, i) => ({
        chatId: id,
        handle: '@x' + i,
        telegramId: i + 1,
        messageCount: 5,
        lastSeenAt: new Date(100),
      })),
    );
    await db.collection('chat_members').insertOne({
      chatId: id,
      handle: '@renamedLast',
      telegramId: 101,
      messageCount: 7,
      lastSeenAt: new Date(110),
    });
    const stop = new AbortController();
    const calls: number[] = [];
    await repo.migratePresence(
      id,
      async (member) => {
        calls.push(member.telegramId);
        if (calls.length === 100) stop.abort();
      },
      stop.signal,
    );
    const write = vi.fn().mockResolvedValue(undefined);
    for (let i = 0; i < 2; i++) await repo.migratePresence(id, write, new AbortController().signal);
    expect(calls).toHaveLength(100);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ messageCount: 12, handle: '@renamedLast' }),
    );
  });

  it('re-embeds legacy vectors, checkpoints each row, and guards concurrent edits', async () => {
    const knowledge = new KnowledgeRepo(db);
    const memoryItems = new MemoryItemsRepo(db);
    const storage = { knowledge, memoryItems } as unknown as Storage;
    await KnowledgeRepo.ensureIndexes(db);
    await MemoryItemsRepo.ensureIndexes(db);
    await db
      .collection('memory_items')
      .insertOne({ chatId: -221, status: 'active', text: 'bonjour', embedding: [1, 0] });
    const seed = {
      key: 'hello',
      aliases: ['greetings'],
      topic: 'saluti',
      text: 'hello',
      tags: ['en'],
      salience: 1,
    };
    await knowledge.upsertMany([seed]);
    const space = { model: 'main', version: '1', dim: 2 };
    const embedder = {
      enabled: true,
      embed: async () => [],
      embedBatch: async (texts: string[]) => ({ space, vectors: texts.map(() => [1, 0]) }),
    };
    await expect(backfillEmbeddings(storage, embedder, 2)).resolves.toEqual({
      memoryTotal: 1,
      knowledgeTotal: 1,
    });
    await knowledge.upsertMany([seed]);
    await expect(backfillEmbeddings(storage, embedder, 2)).resolves.toEqual({
      memoryTotal: 0,
      knowledgeTotal: 0,
    });
    const previous = (await knowledge.listAll())[0]!;
    await knowledge.upsertMany([{ ...seed, text: 'changed' }]);
    expect((await knowledge.listAll())[0]?.embedding).toBeUndefined();
    expect(await knowledge.setEmbedding(previous, [0, 1], space)).toBe(false);
    expect(await memoryItems.listMissingEmbedding({ ...space, model: 'fallback' })).toHaveLength(1);
    expect(await memoryItems.listMissingEmbedding({ ...space, version: '2' })).toHaveLength(1);
    expect(await memoryItems.listMissingEmbedding(space)).toHaveLength(0);
  });
  it('resumes interrupted erasure, blocks source replay and preserves a distinct actor with the same old name', async () => {
    const local = db.client.db('erasure');
    const users = new UsersRepo(local);
    const terms = new TermsRepo(local);
    const memoryPrivacy = new MemoryPrivacyGuard(local);
    const socialProfiles = new MongoSocialProfileStore(local, memoryPrivacy);
    const memoryItems = new MemoryItemsRepo(local, memoryPrivacy);
    const messages = new MessagesRepo(local, 100, 30, terms);
    const storage = Object.assign(Object.create(Storage.prototype), {
      db: local,
      terms,
      users,
      messages,
      memoryPrivacy,
      memoryItems,
      socialProfiles,
      modes: { deleteByCreator: vi.fn() },
      facts: { deleteByUser: vi.fn() },
      updateInbox: { redactByActor: vi.fn() },
      paroliere: new ParoliereRepository(local),
      cruciverba: new CruciverbaRepository(local),
      speechJobs: { eraseActor: vi.fn() },
      projects: { eraseActor: vi.fn() },
      companionMemory: { eraseActor: vi.fn() },
    }) as Storage;
    const chatId = -288;
    await users.upsertFromPerson(a);
    await terms.accept(a.userHandle, 42);
    await messages.add(
      chatId,
      a.userHandle,
      false,
      { timestamp: new Date(), messageText: 'hello' },
      { messageId: 101, telegramId: 42 },
    );
    await local
      .collection('messages')
      .insertOne({ chatId, messageId: 102, userHandle: a.userHandle, telegramId: 43 });
    await local.collection('memory_items').insertMany([
      { chatId, sourceMessageIds: [101] },
      { chatId, sourceMessageIds: [102] },
    ]);
    await local.collection('social_member_profiles').insertOne({
      chatId,
      telegramId: 43,
      handle: a.userHandle,
      facets: [{ sourceMessageIds: [101] }, { sourceMessageIds: [102] }],
      version: 1,
    });
    const legacy = local.collection('terms_acceptance');
    await legacy.insertMany(
      ['@A', '@irrelevant'].map((handle) => ({ handle, accepted: true, declined: false })),
    );
    const callback = vi
      .fn()
      .mockRejectedValueOnce(new Error('interrupted'))
      .mockResolvedValue(undefined);
    await expect(new TermsService(storage, callback).decline('@irrelevant', 42)).rejects.toThrow(
      'interrupted',
    );
    expect(await terms.hasAccepted(42)).toBe(false);
    expect(await terms.pendingErasures()).toHaveLength(1);
    expect(await legacy.findOne({ handle: '@A' })).toMatchObject({
      accepted: false,
      declined: true,
    });
    expect(await legacy.findOne({ handle: '@irrelevant' })).toMatchObject({
      accepted: true,
      declined: false,
    });
    await new TermsService(storage, callback).recoverPending();
    expect(await terms.pendingErasures()).toHaveLength(0);
    expect(await memoryPrivacy.allowsSources(chatId, [101])).toBe(false);
    expect(await memoryPrivacy.allowsSources(chatId, [102])).toBe(true);
    expect(await local.collection('messages').countDocuments({ telegramId: 43 })).toBe(1);
    expect(await local.collection('memory_items').countDocuments()).toBe(1);
    expect(
      await local.collection('social_member_profiles').findOne({ telegramId: 43 }),
    ).toMatchObject({ facets: [{ sourceMessageIds: [102] }] });
  });
  it('requires active consent to change history mode and isolates the choice by actor and topic across restarts', async () => {
    const terms = new TermsRepo(db);
    await terms.accept('@person', 1010);
    expect(await terms.setWithoutHistory(1010, -2, 9, true)).toBe(true);
    const resumed = new TermsRepo(db);
    expect(await resumed.withoutHistory(1010, -2, 9)).toBe(true);
    expect(await resumed.withoutHistory(1010, -2, null)).toBe(false);
    expect(await resumed.withoutHistory(1010, -3, 9)).toBe(false);
    expect(await resumed.withoutHistory(1011, -2, 9)).toBe(false);
    expect(await resumed.setWithoutHistory(1010, -2, 9, false)).toBe(true);
    expect(await resumed.withoutHistory(1010, -2, 9)).toBe(false);
    await terms.decline('@person', 1010);
    expect(await resumed.setWithoutHistory(1010, -2, 9, true)).toBe(false);
  });

  it('removes one personal memory by ID, never a lookalike or a different topic', async () => {
    const local = db.client.db('facts');
    const privacy = new MemoryPrivacyGuard(local);
    const repo = new MemoryItemsRepo(local, privacy);
    const subject = { telegramId: 11, aliases: ['@old', '@new'] };
    const owned = {
      chatId: -33,
      subjectType: 'user',
      status: 'active',
      telegramTopicId: 7,
      subjectHandle: '@old',
      sourceMessageIds: [101],
      text: 'sample',
    };
    const result = await local
      .collection('memory_items')
      .insertMany([
        owned,
        { ...owned, subjectTelegramId: 12 },
        { ...owned, subjectTelegramId: 11, telegramTopicId: 8 },
        { ...owned, subjectTelegramId: 11, subjectHandle: '@earlier' },
      ]);
    const ids = Object.values(result.insertedIds).map((id) => id.toHexString());
    expect(await repo.listForActor(-33, 7, subject)).toHaveLength(2);
    expect(await repo.forgetById(-33, ids[0]!, { telegramTopicId: 8, subject })).toBe(false);
    expect(await repo.forgetById(-33, ids[1]!, { telegramTopicId: 7, subject })).toBe(false);
    expect(await repo.forgetById(-33, ids[0]!, { telegramTopicId: 7, subject })).toBe(true);
    expect(await repo.listForActor(-33, 7, subject)).toHaveLength(1);
    expect(await repo.listForActor(-33, 8, subject)).toHaveLength(1);
    expect(await local.collection('memory_items').countDocuments()).toBe(3);
  });
  it('reserves generated aliases and keeps a recycled synthetic name isolated', async () => {
    const users = new UsersRepo(db);
    await db.collection('users').insertOne({ telegramId: 990, handle: '@id991' });
    const handle = await users.upsertFromPerson({ telegramId: 991, userHandle: '@id991' });
    expect(handle).not.toBe('@id991');
    expect(await users.listAliasesByTelegramId(991)).toEqual([handle]);
    expect(await users.upsertFromPerson({ telegramId: 992, userHandle: handle })).toBe('@id992');
  });
  it('serializes competing game starts, rejects stale receipts, and displays the current stable name', async () => {
    const users = new UsersRepo(db);
    const terms = new TermsRepo(db);
    const actor = { telegramId: 600, userHandle: '@initial' };
    await terms.accept(actor.userHandle, actor.telegramId);
    await users.upsertFromPerson(actor);
    const game = new ParoliereService(new ParoliereRepository(db));
    const [first, second] = await Promise.all(
      [1, 2].map((id) => game.forTopic(40, id, 600).startRound(-88, actor)),
    );
    expect(first?.game.roundNumber).toBe(second?.game.roundNumber);
    const old = game.forTopic(40);
    await old.getActiveGame(-88);
    const round = first!.game;
    await game.forTopic(40, 3, 600).guess(-88, actor, round.word);
    await expect(old.setBoardMessageIds(-88, round.roundNumber, [501])).rejects.toThrow();
    await users.upsertFromPerson({ ...actor, userHandle: '@changed' });
    const topic = new ParoliereRepository(db).scoped({ topicId: 40 });
    expect((await topic.getLeaderboard(-88))[0]?.userHandle).toBe('@changed');
  });
  it('survives concurrent team joins, duplicate receipt and withdrawal during active play', async () => {
    const terms = new TermsRepo(db);
    const chatId = -345;
    const topicId = 8;
    const repo = new ParoliereRepository(db);
    const game = new ParoliereService(repo);
    const starter = { telegramId: 8001, userHandle: '@starter' };
    for (const id of [8001, 8002, 8003]) await terms.accept('@player' + id, id);
    await game
      .forTopic(topicId, 11, 8001)
      .startRound(chatId, starter, undefined, { cooperative: true });
    const join = (id: number) => game.forTopic(topicId, id, id).teamAction(chatId, 'entra');
    await Promise.all([join(8002), join(8003)]);
    await join(8002);
    const read = () => new ParoliereRepository(db).scoped({ topicId }).getActiveGame(chatId);
    expect((await read())?.teamIds?.sort()).toEqual([8001, 8002, 8003]);
    await terms.decline('@starter', 8001);
    await repo.eraseActor(8001, ['@starter']);
    expect((await read())?.starter.telegramId).toBe(0);
    expect((await read())?.teamIds?.sort()).toEqual([8002, 8003]);
    await game.forTopic(topicId, 12, 8002).teamAction(chatId, 'esci');
    await repo.eraseActor(8003, []);
    expect(await read()).toBeNull();
    expect((await db.collection('paroliere_games').findOne({ chatId }))?.['status']).toBe(
      'cancelled',
    );
  });
});
