/**
 * Recovery drill only. No application configuration, Telegram client, network service,
 * existing URI, input path or real backup is accepted by this entry point.
 *
 * GOONEURO_TEST_MONGOD=/path/to/mongod node --import tsx scripts/verify-restore-isolated.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BSON, type Db, type Document } from 'mongodb';
import { withIsolatedMongo } from './lib/isolatedMongo.js';
import { writeBsonSnapshot } from './lib/bsonSnapshot.js';
import { TermsRepo, type Consent } from '../src/storage/repositories/terms.js';
import { SpeechJobsRepo, type SpeechJob } from '../src/storage/repositories/speechJobs.js';
import { UpdateInboxRepo } from '../src/storage/repositories/updateInbox.js';
import { MessagesRepo } from '../src/storage/repositories/messages.js';

const BOT = '91';
const revoked = 42;
const retained = 43;
const collections = [
  'actor_consent',
  'messages',
  'speech_jobs',
  'terms_acceptance',
  'update_inbox',
];
const hash = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');
const elapsed = (since: number) => Math.round(performance.now() - since);
const input = (updateId: number, actorTelegramId: number) => ({
  botId: BOT,
  chatId: -90,
  conversationKey: 'synthetic',
  actorTelegramId,
  updateId,
  payload: { text: 'synthetic' },
});

async function seed(db: Db) {
  await TermsRepo.ensureIndexes(db);
  const terms = new TermsRepo(db);
  await terms.accept('@a', revoked);
  await terms.accept('@b', retained);
  const old = db.collection('terms_acceptance');
  await old.createIndex({ handle: 1 }, { unique: true });
  await old.insertMany(
    ['@a', '@b'].map((handle) => ({
      handle,
      accepted: true,
      declined: false,
      updatedAt: new Date(),
    })),
  );
  await new MessagesRepo(db, 20, 7).ensureIndexes();
  await db.collection('messages').insertMany(
    [revoked, retained].map((telegramId) => ({
      telegramId,
      chatId: -90,
      text: 'synthetic',
      createdAt: new Date(),
      timestamp: new Date(),
    })),
  );
  await UpdateInboxRepo.ensureIndexes(db);
  const inbox = new UpdateInboxRepo(db);
  for (const id of [1, 2, 3, 4]) {
    assert.equal(
      await inbox.enqueue(input(id, id === 2 ? revoked : retained), 10, 10240),
      'inserted',
    );
  }
  const receipt = await inbox.claim(BOT, 1, 'seed');
  assert(receipt && (await inbox.complete(receipt)));
  assert(await inbox.claim(BOT, 4, 'lost-lease', new Date(0), 1000));

  const jobs = new SpeechJobsRepo(db);
  await jobs.ensureIndexes();
  for (const actorId of [revoked, retained]) {
    const id = 'job-' + actorId;
    await jobs.enqueue({
      _id: id,
      botId: Number(BOT),
      chatId: -90,
      threadId: 8,
      actorId,
      requestId: actorId,
      source: 'current',
      sourceId: actorId,
      fileId: 'mock',
      format: 'srt',
      model: 'mock',
      consent: [{ id: actorId, revision: 1 }],
    });
    await jobs.attach(id, actorId + 100);
    assert.equal((await jobs.claim(Number(BOT), 'seed'))?._id, id);
    assert(
      await jobs.renew(id, 'seed', {
        durationMs: 30_000,
        calls: 1,
        segments: [{ source: 'current', text: 'synthetic' }],
        languages: ['it'],
        probabilityCount: 1,
        probabilitySum: 0.91,
      }),
    );
  }
  await db.collection('speech_jobs').updateMany({}, { $set: { leaseUntil: new Date(0) } });
  assert.deepEqual((await db.listCollections().toArray()).map((c) => c.name).sort(), collections);
}

/** Separate, synthetic post-snapshot checkpoint. It must travel independently of a stale backup. */
async function checkpoint(db: Db, root: string, manifestHash: string) {
  const terms = new TermsRepo(db);
  const revision = await terms.decline('@a', revoked);
  const inbox = new UpdateInboxRepo(db);
  const late = await inbox.claim(BOT, 3, 'after-snapshot');
  assert(late && (await inbox.complete(late)));
  const notices = await db.collection<Consent>('actor_consent').find({ declined: true }).toArray();
  const receipts = await db.collection('update_inbox').find({ status: 'done' }).toArray();
  assert.equal(notices.length, 1);
  assert.equal(receipts.length, 2);
  assert(receipts.every((doc) => !doc.payload));
  const record = Buffer.from(
    BSON.EJSON.stringify({ manifestHash, revision, notices, receipts }, { relaxed: false }),
  );
  await writeFile(join(root, 'recovery.ejson'), record, { flag: 'wx', mode: 0o600 });
  // A deliberately non-journalled change makes the loss measurement observable.
  await db
    .collection('messages')
    .insertOne({ telegramId: retained, text: 'synthetic after snapshot' });
  return {
    digest: hash(record),
    revision,
    sourceCount: await db.collection('messages').countDocuments({ telegramId: retained }),
  };
}

interface Entry {
  collection: string;
  type: string;
  filename: string;
  metadataName: string;
  documents: number;
  bytes: number;
  sha256: string;
  metadata: { sha256: string; bytes: number };
}
async function restore(db: Db, root: string, manifestHash: string) {
  assert.equal((await db.listCollections().toArray()).length, 0);
  const raw = await readFile(join(root, 'manifest.json'));
  assert.equal(hash(raw), manifestHash);
  const manifest = BSON.EJSON.parse(raw.toString()) as {
    complete: boolean;
    format: string;
    collections: Entry[];
    finishedAt: Date;
  };
  assert(manifest.complete && manifest.format === 'goonerbot-raw-bson-v1');
  assert.deepEqual(manifest.collections.map((c) => c.collection).sort(), collections);
  let documents = 0;
  let indexes = 0;
  for (const entry of manifest.collections) {
    assert.equal(entry.type, 'collection');
    assert(/^\d{4}-[a-f0-9]{20}\.bson$/.test(entry.filename));
    assert.equal(entry.metadataName, entry.filename.replace('.bson', '.metadata.json'));
    const metadata = await readFile(join(root, entry.metadataName));
    const file = await readFile(join(root, entry.filename));
    assert.equal(hash(metadata), entry.metadata.sha256);
    assert.equal(metadata.length, entry.metadata.bytes);
    assert.equal(hash(file), entry.sha256);
    assert.equal(file.length, entry.bytes);
    const meta = BSON.EJSON.parse(metadata.toString()) as {
      name: string;
      indexes: Document[];
      options: Document;
    };
    assert.equal(meta.name, entry.collection);
    assert.deepEqual(meta.options, {});
    const collection = await db.createCollection(meta.name);
    const docs: Document[] = [];
    for (let offset = 0; offset < file.length; ) {
      const length = file.readInt32LE(offset);
      assert(length >= 5 && offset + length <= file.length);
      docs.push(BSON.deserialize(file.subarray(offset, offset + length)));
      offset += length;
    }
    assert.equal(docs.length, entry.documents);
    if (docs.length) await collection.insertMany(docs);
    assert.equal(await collection.countDocuments(), docs.length);
    documents += docs.length;
    for (const index of meta.indexes) {
      if (index.name === '_id_') continue;
      const { key, name, unique, expireAfterSeconds, partialFilterExpression } = index;
      await collection.createIndex(key, {
        name,
        ...(unique !== undefined ? { unique } : {}),
        ...(expireAfterSeconds !== undefined ? { expireAfterSeconds } : {}),
        ...(partialFilterExpression ? { partialFilterExpression } : {}),
      });
    }
    const actual = await collection.listIndexes().toArray();
    assert.equal(actual.length, meta.indexes.length);
    for (const spec of meta.indexes)
      assert.deepEqual(
        actual.find((index) => index.name === spec.name),
        spec,
      );
    indexes += actual.length;
  }
  return { indexes, documents, finishedAt: manifest.finishedAt };
}

/** Fence restored readers first. The drill contains only the allowlisted collections. */
async function recover(db: Db, root: string, manifestHash: string, deltaHash: string) {
  const raw = await readFile(join(root, 'recovery.ejson'));
  assert.equal(hash(raw), deltaHash);
  const delta = BSON.EJSON.parse(raw.toString()) as {
    manifestHash: string;
    revision: number;
    notices: Consent[];
    receipts: Document[];
  };
  assert.equal(delta.manifestHash, manifestHash);
  assert(
    delta.notices.some(
      (doc) => doc._id === revoked && doc.declined && doc.revision === delta.revision,
    ),
  );
  const terms = new TermsRepo(db);
  const jobs = new SpeechJobsRepo(db);
  const inbox = new UpdateInboxRepo(db);
  for (const notice of delta.notices) {
    assert(notice.declined && !notice.accepted);
    const prior = await db.collection<Consent>('actor_consent').findOne({ _id: notice._id });
    if (prior && prior.revision > notice.revision) throw new Error('Stale revocation journal');
    await db
      .collection<Consent>('actor_consent')
      .replaceOne({ _id: notice._id }, { ...notice, cleanupPending: true }, { upsert: true });
    // Only the two synthetic aliases seeded above are in scope. Never derive a real alias from a notice.
    assert.equal(notice._id, revoked);
    const aliases = ['@a'];
    await terms.revokeLegacyAliases(aliases);
    await jobs.eraseActor(notice._id);
    await inbox.redactByActor(notice._id);
    await db.collection('messages').deleteMany({ telegramId: notice._id });
    await terms.completeErasure(notice._id, notice.revision, aliases);
  }
  for (const receipt of delta.receipts) {
    assert(receipt.status === 'done' && !receipt.payload);
    await db
      .collection('update_inbox')
      .replaceOne({ botId: receipt.botId, updateId: receipt.updateId }, receipt, { upsert: true });
  }
  await inbox.quarantineExpired(BOT);
  assert.equal(await terms.revision(revoked), null);
  assert.equal(await terms.hasDeclined(revoked), true);
  const old = db.collection('terms_acceptance');
  assert(await old.findOne({ handle: '@a', declined: true, accepted: false }));
  assert(await old.findOne({ handle: '@b', declined: false, accepted: true }));
  assert.equal((await terms.pendingErasures()).length, 0);
  assert.equal(await db.collection('messages').countDocuments({ telegramId: revoked }), 0);
  assert.equal(
    await db.collection<SpeechJob>('speech_jobs').countDocuments({ 'consent.id': revoked }),
    0,
  );
}

async function drill(root: string) {
  const source = await withIsolatedMongo(async (db) => {
    await seed(db);
    const before = performance.now();
    const snapshot = await writeBsonSnapshot(
      db,
      root,
      new Date(),
      'Disposable single-writer fixture',
      async () => {
        assert.equal(db.databaseName, 'isolated');
      },
      () => {},
    );
    const backupMs = elapsed(before);
    const delta = await checkpoint(db, root, snapshot.manifestSha256);
    return { ...snapshot, backupMs, delta, lossBoundary: Date.now() };
  });
  // The source is stopped and deleted before starting a fresh mongod.
  return withIsolatedMongo(async (db) => {
    const before = performance.now();
    const { indexes, documents, finishedAt } = await restore(db, root, source.manifestSha256);
    const restoreMs = elapsed(before);
    await assert.rejects(recover(db, root, source.manifestSha256, 'invalid'));
    await recover(db, root, source.manifestSha256, source.delta.digest);
    await recover(db, root, source.manifestSha256, source.delta.digest);
    const recoveryMs = elapsed(before);
    const inbox = new UpdateInboxRepo(db);
    for (const id of [1, 2, 3, 4])
      assert.equal(
        await inbox.enqueue(input(id, id === 2 ? revoked : retained), 10, 10240),
        'duplicate',
      );
    assert.equal((await inbox.listQueued(BOT)).length, 0);
    const statuses = (
      await db.collection('update_inbox').find().sort({ updateId: 1 }).toArray()
    ).map((doc) => doc.status);
    assert.deepEqual(statuses, ['done', 'cancelled', 'done', 'outcome_unknown']);
    const jobs = new SpeechJobsRepo(db);
    const resumed = await jobs.claim(Number(BOT), 'restore');
    assert.equal(resumed?.actorId, retained);
    assert.equal(resumed?.checkpoint?.durationMs, 30_000);
    assert.equal(await jobs.claim(Number(BOT), 'second-worker'), null);
    const lostMessages =
      source.delta.sourceCount -
      (await db.collection('messages').countDocuments({ telegramId: retained }));
    assert.equal(lostMessages, 1);
    return {
      synthetic: true,
      externalSends: 0,
      collections: source.collections,
      documents,
      indexes,
      backupMs: source.backupMs,
      restoreMs,
      recoveryMsIncludingJournalAndReplay: recoveryMs,
      snapshotGapMs: source.lossBoundary - finishedAt.getTime(),
      lostUnjournalledMessages: lostMessages,
      revocationRevision: source.delta.revision,
      legacyRevocationVerified: true,
      receipts: 2,
      quarantined: 1,
      resumeAtMs: resumed?.checkpoint?.durationMs,
    };
  });
}

assert.equal(process.argv.length, 2, 'This drill never accepts a real URI or backup path');
const root = await mkdtemp(join(tmpdir(), 'gooneuro-restore-'));
try {
  process.stdout.write(JSON.stringify(await drill(root)) + '\n');
} finally {
  await rm(root, { recursive: true, force: true });
}
