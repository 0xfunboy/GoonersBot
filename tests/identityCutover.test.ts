import { describe, it, expect } from 'vitest';
import { inspectIdentityMigration, inspectRollback } from '../src/storage/identityMigration.js';
import { TermsRepo } from '../src/storage/repositories/terms.js';
import { BansRepo } from '../src/storage/repositories/bans.js';
import { useIsolatedMongo } from './isolatedMongo.js';

describe.skipIf(!process.env['GOONEURO_TEST_MONGOD'])('identity cutover and recovery', () => {
  const getDb = useIsolatedMongo();
  it('requires an eligible operator and the ID equivalent of a legacy restricted list', async () => {
    const db = getDb();
    const settings = { admins: ['@support'], allowed: ['@guest'] };
    const before = await inspectIdentityMigration(db, settings);
    expect(before.stats).toMatchObject({
      eligibleOperators: 0,
      missingAllowlistIds: true,
      ready: false,
    });
    const options = { ...settings, adminIds: [7], allowedIds: [8] };
    const bans = new BansRepo(db);
    await bans.ban('telegram:7', 0, null);
    expect((await inspectIdentityMigration(db, options)).stats.ready).toBe(false);
    await db.collection('bot_admins').insertOne({ telegramId: 10, handle: '@moved' });
    expect((await inspectIdentityMigration(db, options)).stats.ready).toBe(true);
    await bans.unban('telegram:7');
  });
  it('keeps unresolved active bans blocking and covers verified aliases once across restarts', async () => {
    const db = getDb();
    const bans = new BansRepo(db);
    const now = new Date();
    await db
      .collection('bans')
      .insertOne({ handle: '@expired', bannedAt: new Date(1), bannedUntil: new Date(2) });
    expect(await bans.hasPendingLegacyBans()).toBe(false);
    for (const [handle, id] of [
      ['@new', 21],
      ['@old', 21],
      ['@reused', 22],
    ] as const) {
      await db.collection('users').insertOne({ handle, telegramId: id });
      await db.collection('chat_members').insertOne({ handle, telegramId: id === 22 ? 23 : id });
      await bans.ban(handle, handle === '@old' ? 0 : 3600, null);
    }
    const options = { admins: [], allowed: [], adminIds: [7] };
    const pending = await inspectIdentityMigration(db, options);
    expect(pending.stats).toMatchObject({ pendingBans: 3, skippedBans: 1, ready: false });
    expect(await bans.isBanned('telegram:21')).toBe(false);
    expect(await db.collection('legacy_ban_transfers').countDocuments()).toBe(0);
    const reviewed = { ...pending.needsReview[0]!, telegramId: 22 };
    await expect(
      inspectIdentityMigration(db, {
        ...options,
        applyBans: true,
        reviewedBans: [{ ...reviewed, from: new Date(2).toISOString() }],
      }),
    ).rejects.toThrow(/Review/);
    const result = await inspectIdentityMigration(db, {
      ...options,
      applyBans: true,
      reviewedBans: [reviewed],
    });
    expect(result.stats).toMatchObject({
      pendingBans: 0,
      coveredBans: 3,
      insertedBans: 2,
      ready: true,
    });
    expect(await new BansRepo(db).hasPendingLegacyBans()).toBe(false);
    expect(await bans.isBanned('telegram:21', new Date(now.getTime() + 7200000))).toBe(true);
    expect(await bans.isBanned('telegram:22')).toBe(true);
    expect(await bans.isBanned('telegram:23')).toBe(false);
    await bans.unban('telegram:21');
    expect(
      (await inspectIdentityMigration(db, { ...options, applyBans: true })).stats.insertedBans,
    ).toBe(0);
    expect(await bans.isBanned('telegram:21')).toBe(false);
    await bans.ban('@old', 7200, null);
    expect(await bans.hasPendingLegacyBans()).toBe(true);
  });
  it('does not silently replace a shorter existing ID ban with a permanent one', async () => {
    const db = getDb();
    const bans = new BansRepo(db);
    for (const table of ['users', 'chat_members'])
      await db.collection(table).insertOne({ handle: '@shorter', telegramId: 90 });
    await bans.ban('@shorter', 0, null);
    await bans.ban('telegram:90', 3600, null);
    const result = await inspectIdentityMigration(db, {
      admins: [],
      allowed: [],
      applyBans: true,
      adminIds: [7],
    });
    expect(result.stats.ready).toBe(false);
    expect(await db.collection('bans').findOne({ handle: 'telegram:90' })).toMatchObject({
      bannedUntil: expect.any(Date),
    });
  });
  it('blocks rollback if a revocation was interrupted or restored without legacy reconciliation', async () => {
    const db = getDb();
    const terms = new TermsRepo(db);
    await db.collection('users').insertOne({ handle: '@early', telegramId: 43 });
    const old = db.collection('terms_acceptance');
    await old.insertOne({ handle: '@Early', accepted: true, declined: false });
    await terms.accept('@current', 43);
    const revision = await terms.decline('@current', 43);
    expect(await inspectRollback(db)).toEqual({
      pendingErasures: 1,
      staleRevocations: 1,
      consentReady: false,
    });
    await terms.revokeLegacyAliases(['@early']);
    expect(await inspectRollback(db)).toEqual({
      pendingErasures: 1,
      staleRevocations: 0,
      consentReady: false,
    });
    await terms.completeErasure(43, revision, ['@early']);
    expect((await inspectRollback(db)).consentReady).toBe(true);
    await old.updateOne({ handle: '@Early' }, { $set: { accepted: true, declined: false } });
    expect(await inspectRollback(db)).toEqual({
      pendingErasures: 0,
      staleRevocations: 1,
      consentReady: false,
    });
  });
});
