import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Api, Context } from 'grammy';
import type { SpeechOptions, SpeechCheckpoint } from '../src/providers/voice/stt.js';
import type { SpeechJob } from '../src/storage/repositories/speechJobs.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import { prepareSpeech, prepareSpeechCommand, SpeechWorker } from '../src/telegram/speechJobs.js';
import { directSpeechRequest, processTurnSpeech } from '../src/telegram/speech.js';
import { SpeechJobsRepo } from '../src/storage/repositories/speechJobs.js';
import { useIsolatedMongo } from './isolatedMongo.js';

const checkpoint: SpeechCheckpoint = {
  calls: 1,
  durationMs: 30000,
  languages: ['it'],
  probabilityCount: 1,
  probabilitySum: 0.9,
  segments: [{ text: 'prima parte', source: 'reply', startMs: 150, endMs: 1000 }],
};

function fixture() {
  const revision = vi.fn(async (_id: number): Promise<number | null> => 1);
  const getFile = vi.fn().mockResolvedValue({ file_path: 'audio/1' });
  const sendDocument = vi.fn().mockResolvedValue({ message_id: 842 });
  const editMessageText = vi.fn().mockResolvedValue({});
  const editMessageReplyMarkup = vi.fn().mockResolvedValue({});
  const api = { getFile, sendDocument, editMessageText, editMessageReplyMarkup } as unknown as Api;
  const ctx = {
    api,
    me: { id: 3 },
    message: {
      message_id: 982,
      reply_to_message: {
        message_id: 12,
        audio: { duration: 89, file_id: 'tiny', file_size: 999 },
      },
    },
  } as unknown as Context;
  const transcribeSpeech = vi.fn(async (_audio: Buffer, options: SpeechOptions) => {
    await options.checkpoint?.(checkpoint);
    return {
      source: 'reply',
      status: 'ok',
      text: 'prima parte',
      attempts: 1,
      durationMs: 89000,
      segments: checkpoint.segments,
    };
  });
  const jobs = {
    enqueue: vi.fn().mockResolvedValue(true),
    claim: vi.fn(),
    claimNotice: vi.fn().mockResolvedValue(null),
    acknowledgeNotice: vi.fn(),
    attach: vi.fn(),
    release: vi.fn(),
    cancel: vi.fn().mockResolvedValue(false),
    unconfirmed: vi.fn().mockResolvedValue(false),
    renew: vi.fn().mockResolvedValue(true),
    delivered: vi.fn(),
    leaveRunning: vi.fn(async (_id: string, _owner: string, state: string) => state === 'sending'),
  };
  const record = vi.fn().mockResolvedValue(undefined);
  const services = {
    config: { voice: { stt: { whisperBin: 'mock', whisperModel: 'mock.bin', language: 'auto' } } },
    getLanguage: async () => 'italian',
    media: { canTranscribe: true, transcribeSpeech },
    storage: {
      speechJobs: jobs,
      terms: { revision },
      users: { getByTelegramId: async () => ({ handle: '@a' }) },
    },
    permissions: { checkAll: async () => true },
    isApproved: () => true,
    usage: { isUnderLimit: async () => true, record },
    localizer: { t: (key: string) => key },
  };
  const input = {
    args: ['srt'],
    message: { messageText: '/stt srt' },
    person: { telegramId: 42, userHandle: '@a' },
    context: { chatId: -3, threadId: 44, isGroup: true, repliedToTelegramId: 43 },
    services,
  } as unknown as HandlerInput;
  const worker = new SpeechWorker(api, 3, input.services);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('audio')),
  );
  const prepare = async () => {
    const response = await prepareSpeechCommand(ctx, input);
    const job = jobs.enqueue.mock.calls[0]![0] as SpeechJob;
    jobs.claim.mockResolvedValue({
      ...job,
      expiresAt: new Date(Date.now() + 60_000),
      progressId: 33,
      checkpoint,
    });
    return { job, response };
  };
  return {
    worker,
    jobs,
    revision,
    record,
    getFile,
    sendDocument,
    editMessageText,
    editMessageReplyMarkup,
    transcribeSpeech,
    prepare,
    ctx,
    input,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('durable local speech work', () => {
  it('preserves the explicit speech language through queueing and resume, even if the configured default changes', async () => {
    const { input, prepare, worker, transcribeSpeech } = fixture();
    input.args = ['srt', 'es'];
    const { job } = await prepare();
    expect(job).toMatchObject({ format: 'srt', language: 'es' });
    input.services.config.voice.stt.language = 'en';
    await worker.runOnce();
    expect(transcribeSpeech.mock.calls[0]?.[1]).toMatchObject({
      language: 'es',
      mode: 'local',
      resume: checkpoint,
    });
  });
  it('rejects a partial job after a TinyASR pack or executable change before downloading audio', async () => {
    const { input, prepare, worker, transcribeSpeech, getFile } = fixture();
    const stt = input.services.config.voice.stt;
    stt.engine = 'auto';
    stt.tinyAsr = { bin: '/mock', directory: '/dir', version: 'a'.repeat(64) };
    await prepare();
    stt.tinyAsr.version = 'b'.repeat(64);
    await worker.runOnce();
    expect(getFile).not.toHaveBeenCalled();
    expect(transcribeSpeech).not.toHaveBeenCalled();
  });
  it('rejects a language for the remote engine before downloading anything', async () => {
    const { input, ctx, getFile, jobs } = fixture();
    input.args = ['remoto', 'it'];
    expect(await prepareSpeechCommand(ctx, input)).toEqual({ text: 'stt_usage' });
    expect(getFile).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });
  it('fetches only the explicitly quoted voice in a direct natural request', async () => {
    const { ctx, input, getFile, transcribeSpeech } = fixture();
    Object.assign(ctx.message!, {
      voice: { file_id: 'current', duration: 4 },
      caption: 'trascrivi il vocale citato',
    });
    ctx.message!.reply_to_message!.audio!.duration = 4;
    input.message.messageText = ctx.message!.caption!;
    const request = directSpeechRequest(input.message.messageText);
    expect(request).toEqual({});
    expect(await prepareSpeech(ctx, input, request!)).toBeUndefined();
    expect(getFile).toHaveBeenCalledTimes(1);
    expect(getFile.mock.calls[0]?.[0]).toBe('tiny');
    await processTurnSpeech(input, 'italian', true);
    expect(transcribeSpeech.mock.calls[0]?.[1].source).toBe('reply');
  });
  it('checks both speech and background cohorts on enqueue and on resume', async () => {
    const { jobs, ctx, input, prepare, worker, getFile } = fixture();
    const config = input.services.config;
    Object.assign(config, { env: { ROLLOUT_SPEECH_PERCENT: 0 } });
    expect((await prepareSpeechCommand(ctx, input))?.text).toBe('stt_unavailable');
    Object.assign(config, { env: { ROLLOUT_BACKGROUND_PERCENT: 0 } });
    expect((await prepareSpeechCommand(ctx, input))?.text).toBe('stt_queue_disabled');
    expect(jobs.enqueue).not.toHaveBeenCalled();
    Object.assign(config, { env: {} });
    await prepare();
    Object.assign(config, { env: { ROLLOUT_CHAT_IDS: [99] } });
    await worker.runOnce();
    expect(getFile).not.toHaveBeenCalled();
  });
  it('pins both participants, queues a file reference without fetching bytes and binds progress to its receipt', async () => {
    const { jobs, prepare, getFile } = fixture();
    const { job, response } = await prepare();
    expect(response?.text).toBe('stt_queued');
    expect(response?.customInlineKeyboard?.[0]?.[0]?.callback_data).toBe('stt_cancel|' + job._id);
    expect(job).toMatchObject({
      source: 'reply',
      sourceId: 12,
      requestId: 982,
      chatId: -3,
      threadId: 44,
      fileId: 'tiny',
      format: 'srt',
      consent: [
        { id: 42, revision: 1 },
        { id: 43, revision: 1 },
      ],
    });
    expect(getFile).not.toHaveBeenCalled();
    await response?.onSentMessageIds?.([33]);
    expect(jobs.attach).toHaveBeenCalledWith(job._id, 33);
  });
  it('rejects missing permissions before fetch, even for audio below the queue threshold', async () => {
    const { input, ctx, jobs, getFile, revision } = fixture();
    ctx.message!.reply_to_message!.audio!.duration = 12;
    revision.mockImplementation(async (id) => (id === 43 ? null : 1));
    expect(await prepareSpeechCommand(ctx, input)).toEqual({ text: 'stt_revoked' });
    expect(jobs.enqueue).not.toHaveBeenCalled();
    expect(getFile).not.toHaveBeenCalled();
  });
  it('resumes at the checkpoint, edits progress and accounts once after securing a delivery claim', async () => {
    const { jobs, prepare, worker, sendDocument, editMessageText, record, transcribeSpeech } =
      fixture();
    const { job } = await prepare();
    await worker.runOnce();
    expect(transcribeSpeech.mock.calls[0]?.[1]).toMatchObject({
      mode: 'local',
      resume: checkpoint,
    });
    expect(jobs.renew).toHaveBeenCalledWith(job._id, expect.any(String), checkpoint);
    expect(editMessageText).toHaveBeenCalledWith(
      -3,
      33,
      'stt_progress',
      expect.anything(),
      expect.anything(),
    );
    expect(sendDocument).toHaveBeenCalledWith(
      -3,
      expect.objectContaining({ filename: 'transcript.srt' }),
      expect.objectContaining({ message_thread_id: 44, reply_parameters: { message_id: 982 } }),
      expect.anything(),
    );
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ transcriptionCalls: 1, audioSeconds: 89, points: 500 }),
    );
    expect(jobs.delivered).toHaveBeenCalledWith(job._id, 'done', 842);
  });
  it('blocks resumed work after revocation and re-acceptance', async () => {
    const { worker, prepare, revision, getFile, sendDocument } = fixture();
    await prepare();
    revision.mockResolvedValue(2);
    await worker.runOnce();
    expect(getFile).not.toHaveBeenCalled();
    expect(sendDocument).not.toHaveBeenCalled();
  });
  it('rechecks consent between the delivery claim and the actual Telegram call', async () => {
    const { jobs, worker, prepare, revision, sendDocument } = fixture();
    const { job } = await prepare();
    jobs.leaveRunning.mockImplementationOnce(async () => {
      revision.mockResolvedValue(null);
      return true;
    });
    await worker.runOnce();
    expect(sendDocument).not.toHaveBeenCalled();
    expect(jobs.delivered).toHaveBeenCalledWith(job._id, 'cancelled');
  });
  it('does not send after cancellation, lease loss or an ambiguous Telegram result', async () => {
    const { jobs, worker, prepare, sendDocument, record } = fixture();
    const { job } = await prepare();
    jobs.leaveRunning.mockResolvedValueOnce(false);
    await worker.runOnce();
    expect(sendDocument).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    sendDocument.mockRejectedValueOnce(new Error('timeout'));
    await worker.runOnce();
    expect(sendDocument).toHaveBeenCalledTimes(1);
    expect(jobs.delivered).toHaveBeenCalledWith(job._id, 'outcome_unknown');
  });
  it('checks immutable actor, topic, bot and original progress receipt for cancellation', async () => {
    const { jobs, worker, prepare } = fixture();
    const { job } = await prepare();
    const editMessageText = vi.fn();
    await worker.cancel({
      from: { id: 942 },
      chat: { id: -3 },
      msg: { message_thread_id: 55, message_id: 101 },
      callbackQuery: { data: 'stt_cancel|' + job._id },
      answerCallbackQuery: vi.fn().mockResolvedValue({}),
      editMessageText,
    } as unknown as Context);
    expect(jobs.cancel).toHaveBeenCalledWith(
      job._id,
      { actorId: 942, botId: 3, chatId: -3, threadId: 55 },
      101,
    );
    expect(editMessageText).not.toHaveBeenCalled();
  });
  it('aborts the running provider on shutdown and releases the job for resumption', async () => {
    const { jobs, worker, prepare, transcribeSpeech, sendDocument } = fixture();
    const { job } = await prepare();
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    transcribeSpeech.mockImplementationOnce(async (_audio, options) => {
      start();
      await new Promise((resolve) =>
        options.signal?.addEventListener('abort', resolve, { once: true }),
      );
      return {
        source: 'reply',
        status: 'cancelled',
        text: '',
        attempts: 1,
        durationMs: 0,
        segments: [],
      };
    });
    worker.start();
    await started;
    await worker.stop();
    expect(jobs.release).toHaveBeenCalledWith(job._id, expect.any(String));
    expect(sendDocument).not.toHaveBeenCalled();
  });
});

describe.skipIf(!process.env['GOONEURO_TEST_MONGOD'])('isolated Mongo speech queue', () => {
  const getDb = useIsolatedMongo();
  beforeEach(async () => {
    await getDb().collection('speech_jobs').deleteMany({});
  });
  it('fences stale owners, resumes completed windows once and suppresses ambiguous sends', async () => {
    const db = getDb();
    const repo = new SpeechJobsRepo(db);
    await repo.ensureIndexes();
    const { job } = await fixture().prepare();
    const coll = db.collection<SpeechJob>('speech_jobs');
    expect(await repo.enqueue(job)).toBe(true);
    expect(await repo.enqueue(job)).toBe(false);
    expect(await repo.claim(3, 'a')).toBeNull();
    await repo.attach(job._id, 33);
    expect((await repo.claim(3, 'a'))?._id).toBe(job._id);
    expect(await repo.claim(3, 'b')).toBeNull();
    expect(await repo.renew(job._id, 'a', checkpoint)).toBe(true);
    await coll.updateOne({ _id: job._id }, { $set: { leaseUntil: new Date(0) } });
    expect((await repo.claim(3, 'b'))?.checkpoint).toEqual(checkpoint);
    expect(await repo.renew(job._id, 'a', checkpoint)).toBe(false);
    expect(await repo.leaveRunning(job._id, 'a', 'sending')).toBe(false);
    expect(await repo.leaveRunning(job._id, 'b', 'sending')).toBe(true);
    await repo.delivered(job._id, 'outcome_unknown');
    const document = await coll.findOne({ _id: job._id });
    expect(document?.checkpoint).toBeUndefined();
    expect(document?.fileId).toBeUndefined();
    expect(await repo.claim(3, 'c')).toBeNull();
  });
  it('quarantines interrupted document sends after the delivery deadline and edits only the existing notice', async () => {
    const db = getDb();
    const repo = new SpeechJobsRepo(db);
    const coll = db.collection<SpeechJob>('speech_jobs');
    const f = fixture();
    const { job } = await f.prepare();
    job._id = 'interrupted';
    await repo.enqueue(job);
    await repo.attach(job._id, 33);
    expect((await repo.claim(3, 'a'))?._id).toBe(job._id);
    expect(await repo.leaveRunning(job._id, 'a', 'sending', 'document')).toBe(true);
    expect(await repo.claimNotice(3)).toBeNull();
    await coll.updateOne({ _id: job._id }, { $set: { sendingUntil: new Date(0) } });
    expect(await repo.claimNotice(4)).toBeNull();
    const fresh = new SpeechJobsRepo(db);
    Object.assign(f.input.services.storage, { speechJobs: fresh });
    await f.worker.runOnce();
    await f.worker.runOnce();
    expect(f.getFile).not.toHaveBeenCalled();
    expect(f.sendDocument).not.toHaveBeenCalled();
    expect(f.editMessageText).toHaveBeenCalledTimes(1);
    expect(f.editMessageText).toHaveBeenCalledWith(
      -3,
      33,
      'stt_delivery_unknown',
      expect.anything(),
      expect.anything(),
    );
    const row = await coll.findOne({ _id: job._id });
    expect(row?.state).toBe('outcome_unknown');
    expect(row?.noticeAt).toBeUndefined();
    expect(row?.fileId).toBeUndefined();
    expect(row?.checkpoint).toBeUndefined();
    expect(await repo.claim(3, 'next')).toBeNull();
  });
  it('permits a single progress edit across workers even if both notice the same interrupted send', async () => {
    const db = getDb();
    const repo = new SpeechJobsRepo(db);
    const { job } = await fixture().prepare();
    await repo.enqueue(job);
    await repo.attach(job._id, 33);
    await repo.claim(3, 'a');
    await repo.leaveRunning(job._id, 'a', 'sending', 'document');
    await db
      .collection<SpeechJob>('speech_jobs')
      .updateOne({ _id: job._id }, { $set: { sendingUntil: new Date(0) } });
    const second = new SpeechJobsRepo(db);
    const results = await Promise.all([repo.claimNotice(3), second.claimNotice(3)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await second.claim(3, 'b')).toBeNull();
  });
  it('conserves a possibly committed inline transcript when a response was lost', async () => {
    const db = getDb();
    const repo = new SpeechJobsRepo(db);
    const coll = db.collection<SpeechJob>('speech_jobs');
    const f = fixture();
    const { job } = await f.prepare();
    job._id = 'inline';
    await repo.enqueue(job);
    await repo.attach(job._id, 34);
    expect((await repo.claim(3, 'a'))?._id).toBe(job._id);
    expect(await repo.leaveRunning(job._id, 'a', 'sending', 'inline')).toBe(true);
    // Simulate older deployments where sending had neither lease nor metadata.
    await coll.updateOne(
      { _id: job._id },
      { $set: { createdAt: new Date(0) }, $unset: { sendingUntil: '', deliveryKind: '' } },
    );
    Object.assign(f.input.services.storage, { speechJobs: repo });
    await f.worker.runOnce();
    expect(f.editMessageText).not.toHaveBeenCalled();
    expect(f.editMessageReplyMarkup).toHaveBeenCalledTimes(1);
    expect(f.editMessageReplyMarkup).toHaveBeenCalledWith(
      -3,
      34,
      {
        reply_markup: {
          inline_keyboard: [[{ text: 'stt_delivery_check', callback_data: 'stt_cancel|inline' }]],
        },
      },
      expect.anything(),
    );
    expect((await coll.findOne({ _id: job._id }))?.state).toBe('outcome_unknown');
    const answerCallbackQuery = vi.fn().mockResolvedValue({});
    const callback = {
      chat: { id: -3 },
      msg: { message_thread_id: 44, message_id: 34 },
      callbackQuery: { data: 'stt_cancel|inline' },
      answerCallbackQuery,
    };
    await f.worker.cancel({ ...callback, from: { id: 42 } } as unknown as Context);
    expect(answerCallbackQuery).toHaveBeenLastCalledWith({
      text: 'stt_delivery_unknown',
      show_alert: true,
    });
    await f.worker.cancel({ ...callback, from: { id: 43 } } as unknown as Context);
    expect(answerCallbackQuery).toHaveBeenLastCalledWith({ text: 'stt_inactive' });
  });
  it('reconciles an accepted file after a crash before updating progress and retries only the idempotent edit', async () => {
    const db = getDb();
    const repo = new SpeechJobsRepo(db);
    const coll = db.collection<SpeechJob>('speech_jobs');
    const f = fixture();
    const { job } = await f.prepare();
    job._id = 'receipt';
    await repo.enqueue(job);
    await repo.attach(job._id, 35);
    await repo.claim(3, 'a');
    await repo.leaveRunning(job._id, 'a', 'sending', 'document');
    await repo.delivered(job._id, 'done', 1234);
    Object.assign(f.input.services.storage, { speechJobs: repo });
    f.editMessageText.mockRejectedValueOnce(new Error('connection lost'));
    await f.worker.runOnce();
    expect(await repo.claimNotice(3)).toBeNull();
    await coll.updateOne({ _id: job._id }, { $set: { noticeAt: new Date(0) } });
    await f.worker.runOnce();
    expect(f.sendDocument).not.toHaveBeenCalled();
    expect(f.editMessageText).toHaveBeenCalledTimes(2);
    expect(f.editMessageText).toHaveBeenLastCalledWith(
      -3,
      35,
      'stt_done',
      expect.anything(),
      expect.anything(),
    );
    expect(await coll.findOne({ _id: job._id })).toMatchObject({ state: 'done', receipt: 1234 });
    expect(await repo.claimNotice(3)).toBeNull();
  });
  it.each([
    [400, 'failed', 'stt_delivery_failed'],
    [504, 'outcome_unknown', 'stt_delivery_unknown'],
  ] as const)(
    'closes the progress message after a transport error %i, and never retries the send',
    async (error_code, state, notice) => {
      const db = getDb();
      const f = fixture();
      const { job } = await f.prepare();
      const repo = new SpeechJobsRepo(db);
      Object.assign(f.input.services.storage, { speechJobs: repo });
      job._id = 'failure' + error_code;
      await repo.enqueue(job);
      await repo.attach(job._id, 36);
      f.sendDocument.mockRejectedValueOnce({ error_code });
      await f.worker.runOnce();
      await f.worker.runOnce();
      expect(f.sendDocument).toHaveBeenCalledTimes(1);
      expect(f.record).toHaveBeenCalledTimes(1);
      expect(f.editMessageText).toHaveBeenLastCalledWith(
        -3,
        36,
        notice,
        expect.anything(),
        expect.anything(),
      );
      expect((await db.collection<SpeechJob>('speech_jobs').findOne({ _id: job._id }))?.state).toBe(
        state,
      );
      expect(await repo.claimNotice(3)).toBeNull();
    },
  );
  it('requires the originating receipt to cancel and purges the checkpoint on revocation of a quoted sender', async () => {
    const db = getDb();
    const repo = new SpeechJobsRepo(db);
    const { job } = await fixture().prepare();
    job._id = 'second';
    const scope = { actorId: 42, chatId: -3, botId: 3, threadId: 44 };
    await repo.enqueue(job);
    await repo.attach(job._id, 33);
    expect(await repo.cancel(job._id, { ...scope, actorId: 900 }, 33)).toBe(false);
    expect(await repo.cancel(job._id, { ...scope, threadId: 99 }, 33)).toBe(false);
    expect(await repo.cancel(job._id, scope, 11)).toBe(false);
    expect(await repo.cancel(job._id, scope, 33)).toBe(true);
    job._id = 'third';
    await repo.enqueue(job);
    await repo.attach(job._id, 34);
    await repo.claim(3, 'a');
    expect(await repo.renew(job._id, 'a', checkpoint)).toBe(true);
    await repo.eraseActor(43);
    expect(await repo.renew(job._id, 'a', checkpoint)).toBe(false);
    expect(await db.collection('speech_jobs').countDocuments()).toBe(0);
  });
});
