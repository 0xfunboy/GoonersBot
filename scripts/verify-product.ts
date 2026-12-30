import { strict as assert } from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';
import { AutopostHistoryRepo } from '../src/storage/repositories/autopostHistory.js';
import { AnimeArchiveJobsRepo } from '../src/storage/repositories/animeArchive.js';
import { EmailsRepo, type EmailDraft } from '../src/storage/repositories/emails.js';
import { publishOnce } from '../src/services/autonomousPoster.js';

/** Only called by verify-companion-isolated with a fresh process-private Mongo server. */
export async function verifyProduct(uri: string, directory: string) {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+$/);
  const name = 'goonerbot_test_' + randomUUID().replaceAll('-', '');
  const client = await MongoClient.connect(uri);
  const db = client.db(name);
  const api = createServer();
  let child: ChildProcess | undefined;
  let transcript = '';
  try {
    await AutopostHistoryRepo.ensureIndexes(db);
    const history = new AutopostHistoryRepo(db);
    const reserve = (ticket: string) => history.reserve(-1, 'news', 'key', ticket);
    const reservations = await Promise.all([reserve('one'), reserve('two')]);
    assert.equal(reservations.filter(Boolean).length, 1);
    const owner = reservations[0] ? 'one' : 'two';
    await db
      .collection('autopost_history')
      .updateOne({ ticket: owner }, { $set: { expiresAt: new Date(0) } });
    assert(await reserve('new'));
    assert.equal(await history.begin(-1, 'key', owner), false);
    const receipt = (ticket: string) => ({
      begin: () => history.begin(-1, 'key', ticket),
      sent: (id: number) => history.sent(-1, 'key', ticket, id),
      release: (dispatched: boolean) => history.release(-1, 'key', ticket, dispatched),
    });
    await assert.rejects(
      publishOnce(receipt('new'), async () => {
        throw Object.assign(new Error('rejected'), { error_code: 400 });
      }),
    );
    assert(await reserve('retry'));
    await assert.rejects(
      publishOnce(receipt('retry'), async () => {
        throw new Error('timeout');
      }),
    );
    assert(!(await reserve('conflict')));
    await history.sent(-1, 'key', 'retry', 42);
    assert.equal(
      (await db.collection('autopost_history').findOne({ state: 'sent' }))?.['messageId'],
      42,
    );
    const jobs = new AnimeArchiveJobsRepo(db);
    const col = db.collection('anime_archive_jobs');
    const now = new Date();
    const later = new Date(now.getTime() + 60000);
    await col.insertOne({
      id: 'job',
      state: 'running',
      leaseOwner: 'worker',
      leaseExpiresAt: later,
      claimCount: 2,
      episodes: [{ id: 'row', attempts: 1, status: 'running', deliveryToken: 'active' }],
    });
    const pause = (worker = 'worker', count = 2) =>
      jobs.pauseJobForQuota('job', 'row', worker, count, later, 'limit', now);
    assert.equal(await pause(), null);
    await col.updateOne({ id: 'job' }, { $set: { 'episodes.0.deliveryToken': null } });
    assert.equal(await pause('old'), null);
    assert.equal(await pause('worker', 1), null);
    assert.equal((await pause())?.episodes[0]?.status, 'pending');
    await col.deleteOne({ id: 'job' });
    await EmailsRepo.ensureIndexes(db);
    const mail = new EmailsRepo(db);
    mail.bindOwner(123);
    const draft: EmailDraft = {
      token: 'receipt',
      ownerTelegramId: 123,
      address: 'me@example.test',
      to: ['you@example.test'],
      subject: 'test',
      text: 'test',
      expiresAt: later,
      state: 'draft',
      messageId: 'synthetic',
    };
    await mail.saveDraft(draft);
    assert.equal(await mail.takeDraft(draft.token, 1, draft.address, false), null);
    const race = await Promise.all(
      [1, 2].map(() => mail.takeDraft(draft.token, 123, draft.address, false)),
    );
    assert.equal(race.filter(Boolean).length, 1);
    assert.equal(race.find(Boolean)?.state, 'unknown');
    process.stdout.write(
      'PASS Mongo news ticket, archive fence, concurrent mailbox confirmation\n',
    );

    let generation = 0,
      issued = false,
      polls = 0,
      sends = 0;
    const methods: string[] = [];
    const fixture = {
      update_id: 77,
      message: {
        message_id: 7,
        from: { id: 123, is_bot: false, first_name: 'Test' },
        chat: { id: 123, type: 'private', first_name: 'Test' },
        date: Math.floor(Date.now() / 1000),
        text: '/help',
        entities: [{ offset: 0, length: 5, type: 'bot_command' }],
      },
    };
    api.on('request', (request, response) => {
      request.resume();
      const method = request.url?.split('/').at(-1)?.toLowerCase() ?? '';
      methods.push(method);
      const ok = (result: unknown) => {
        if (!response.destroyed) {
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ ok: true, result }));
        }
      };
      if (method === 'getme')
        return ok({ id: 555, is_bot: true, first_name: 'Offline', username: 'GooneuroTestBot' });
      if (method === 'getupdates') {
        polls++;
        if (!issued) {
          issued = true;
          return ok([fixture]);
        }
        setTimeout(() => ok([]), 200).unref();
        return;
      }
      if (method === 'sendmessage') {
        const id = ++sends;
        setTimeout(
          () =>
            ok({
              message_id: id,
              date: fixture.message.date,
              chat: fixture.message.chat,
              text: 'fixture',
            }),
          350,
        ).unref();
        return;
      }
      ok(true);
    });
    await new Promise<void>((resolveReady) => api.listen(0, '127.0.0.1', resolveReady));
    const addr = api.address();
    assert(addr && typeof addr !== 'string');
    const root = 'http://127.0.0.1:' + addr.port;
    const waitFor = async (condition: () => boolean) => {
      for (let i = 0; i < 500; i++) {
        if (condition()) return;
        if (child?.exitCode != null) break;
        await delay(50);
      }
      throw new Error(
        'Staging condition timed out ' +
          methods.slice(-10).join(' ') +
          ' ' +
          transcript.slice(-1800),
      );
    };
    let initialCount = 0;
    for (generation = 1; generation <= 2; generation++) {
      polls = 0;
      issued = false;
      child = spawn(process.execPath, [resolve('dist/main.js')], {
        cwd: directory,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          HOME: directory,
          PATH: process.env['PATH'],
          NODE_ENV: 'test',
          TELEGRAM_API_ROOT: root,
          TELEGRAM_BOT_TOKEN: '555:offline-fixture',
          ADMIN_TELEGRAM_IDS: '123',
          APPROVED_STORE_PATH: resolve(directory, 'approved.json'),
          MONGO_URI: uri,
          MONGO_DB: name,
          LLM_BASE_URL: root,
          MINING_LLM_BASE_URL: root,
          LLM_MODEL: 'offline-fixture',
          MEMORY_MINING_ENABLED: 'false',
          LEGACY_MAINTENANCE_ENABLED: 'false',
          KNOWLEDGE_SEED_ON_BOOT: 'false',
          AUTOPOST_ENABLED: 'false',
          EMAIL_ENABLED: 'false',
          LINK_MEDIA_ENABLED: 'false',
          COMPANION_ENABLED: 'false',
          STT_ENABLED: 'false',
        },
      });
      const exited = new Promise<number | null>((resolveExit, reject) => {
        child!.once('exit', resolveExit);
        child!.once('error', reject);
      });
      const collect = (chunk: Buffer) => {
        transcript = (transcript + chunk.toString()).slice(-4000);
      };
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      await waitFor(() => (generation === 1 ? sends > 0 : polls >= 3));
      const start = Date.now();
      child.kill('SIGTERM');
      const code = await Promise.race([exited, delay(29000, -1, { ref: false })]);
      assert.equal(code, 0, transcript);
      assert.equal(
        await db.collection('update_inbox').countDocuments({ updateId: 77, status: 'done' }),
        1,
      );
      if (generation === 1) initialCount = sends;
      else assert.equal(sends, initialCount, 'duplicate sends after restart');
      process.stdout.write(
        'PASS SIGTERM cycle ' +
          generation +
          ' in ' +
          (Date.now() - start) +
          'ms, total mock sends ' +
          sends +
          '\n',
      );
    }
    assert(!methods.some((m) => ['completions', 'embeddings'].includes(m)));
  } finally {
    if (child && child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    api.closeAllConnections();
    api.close();
    await client.close();
  }
}
