// Prove offline di prodotto. Dipendenze esterne sostituite da adattatori in memoria.
// Eseguire accanto a dist/ nella copia isolata, come descritto in RIPRODUCI.md.
import { isDeepStrictEqual } from 'node:util';
import { GroupQuotaService } from './dist/services/groupQuota.js';
import { emptyQuota } from './dist/storage/repositories/chatQuota.js';
import { AutonomousPoster } from './dist/services/autonomousPoster.js';
import { newsCommand } from './dist/telegram/handlers/commands/news.js';
import { voiceCommand } from './dist/telegram/handlers/commands/voice.js';
import { MessagesRepo } from './dist/storage/repositories/messages.js';
import { handleMessage } from './dist/telegram/handlers/message.js';
import { buildIncomingMessage } from './dist/telegram/context.js';
import { buildSocialMiningPrompt } from './dist/social/miner.js';
import { MediaProcessor } from './dist/providers/media/index.js';
import { fileURLToPath } from 'node:url';
const checks = [];
async function check(id, expected, probe) {
  let observed;
  try {
    observed = (await probe()) ?? null;
  } catch (err) {
    observed = { error: err.name, message: err.message };
  }
  checks.push({ id, observed, expected, ok: isDeepStrictEqual(expected, observed) });
}
const context = {
  chatId: -99,
  threadId: 11,
  isGroup: true,
  isBotMentioned: false,
  isReplyToBot: false,
  isGroupAdmin: false,
};
const person = { telegramId: 7, userHandle: 'fixture' };
for (const [id, consent, approved, expected] of [
  ['allowed', true, true, 1],
  ['declined', false, true, 0],
  ['unapproved', true, false, 0],
]) {
  await check('game.' + id, expected, async () => {
    let moves = 0;
    const services = {
      initializeContext: async () => {},
      permissions: { checkAll: async () => true },
      conversation: { isStarted: async () => true, isTrackingEnabled: async () => true },
      terms: { hasDeclined: async () => !consent, hasAccepted: async () => consent },
      isApproved: () => approved,
      storage: { chats: { getAutoengage: async () => false } },
      linkMedia: { enabled: false },
      config: { linkMedia: { maxUrlsPerMessage: 1 } },
      paroliere: {
        getActiveGame: async () => ({ roundNumber: 1 }),
        guess: async () => {
          moves++;
          return { status: 'invalid', message: 'fixture' };
        },
      },
    };
    await handleMessage(
      { reply: async () => undefined },
      person,
      context,
      { messageText: 'R', timestamp: new Date(1) },
      { services, env: {}, botUsername: 'fixturebot' },
    );
    return moves;
  });
}
for (const [id, topic] of [
  ['selected', 11],
  ['general', null],
]) {
  await check('voice.' + id, 'locale', async () => {
    let spoken = '';
    const messages = new MessagesRepo(
      {
        collection: () => ({
          findOne: async (filter) => ({
            messageText: filter.telegramTopicId === topic ? 'locale' : 'altro topic',
            userHandle: 'fixture',
            timestamp: new Date(1),
          }),
        }),
      },
      50,
      1,
    );
    await voiceCommand.handle({
      context: { ...context, threadId: topic ?? undefined },
      services: {
        getLanguage: async () => 'italian',
        storage: { messages },
        tts: {
          enabled: true,
          synth: async (text) => {
            spoken = text;
            return Buffer.from('ok');
          },
        },
      },
    });
    return spoken;
  });
}
for (const placement of ['current', 'reply']) {
  await check('media.audio_document_' + placement, true, async () => {
    const doc = { document: { mime_type: 'audio/ogg', file_id: 'fixture', file_size: 8 } };
    const ctx = {
      message: placement === 'current' ? doc : { reply_to_message: doc },
      api: { getFile: async () => ({ file_path: fileURLToPath(import.meta.url) }) },
    };
    // Il contenuto locale è solo un segnaposto. Non avvengono decodifica o invio.
    const message = await buildIncomingMessage(ctx, { voice: true, image: true, documents: true });
    return Boolean(placement === 'current' ? message.audioBuffer : message.repliedAudioBuffer);
  });
}
for (const [id, marker] of [
  ['legacy', '[transcript of the replied audio/video]:'],
  ['current', '[REPLIED MEDIA TRANSCRIPT — SECONDARY CONTEXT]:'],
]) {
  await check('memory.excludes_quote_' + id, false, () => {
    const prompt = buildSocialMiningPrompt({
      language: 'italian',
      maxObservations: 3,
      existingSocialContext: '',
      messages: [
        {
          messageId: 1,
          handle: 'fixture',
          isBot: false,
          message: { messageText: 'cosa dice?\n' + marker + ' FRASE_ALTRUI' },
        },
      ],
    });
    return prompt.includes('FRASE_ALTRUI');
  });
}
await check('media.null_local_remote_calls', 0, async () => {
  let calls = 0;
  const media = new MediaProcessor(
    {
      capabilities: { transcription: true },
      transcribeAudio: async () => {
        calls++;
        return 'fixture';
      },
    },
    { enabled: true, transcribe: async () => null },
  );
  await media.transcribeVoice(Buffer.from('fixture'), 'audio/ogg');
  return calls;
});
for (const mode of ['empty', 'no_quota', 'valid']) {
  await check('news.' + mode, { imageCalls: 0, photo: false, news: mode === 'valid' }, async () => {
    let imageCalls = 0;
    const item = {
      link: 'https://example.org/item',
      title: 'IT',
      matchedTopics: ['IT'],
      matchedTerms: [],
      source: 'fixture',
      score: 1,
    };
    const poster = new AutonomousPoster(
      { chatCompletion: async () => ({ text: 'fixture' }) },
      { enabled: true, ranked: async () => (mode === 'empty' ? [] : [item]) },
      {
        enabled: true,
        find: async () => {
          imageCalls++;
          return { description: 'fixture', buffer: Buffer.from('fixture') };
        },
      },
      { env: { BOT_USERNAME: 'fixturebot' }, brain: { maxReplyChars: 200 } },
      {
        autopostHistory: { reserve: async () => true },
        messages: { getRecent: async () => [] },
        topicAffinity: { top: async () => [], establishedInterests: async () => [] },
      },
      { topLore: async () => [] },
      { reserve: async () => ({ allowed: mode !== 'no_quota' }) },
    );
    const result = await newsCommand.handle({
      services: { autonomousPoster: poster, getLanguage: async () => 'italian' },
      context,
    });
    return { imageCalls, photo: !!result.imageBuffer, news: !!result.rawText?.includes(item.link) };
  });
}
function clock(start) {
  let now = new Date(start);
  let doc = emptyQuota(-99, 'free', now);
  return {
    advance: (ms) => {
      now = new Date(now.valueOf() + ms);
    },
    q: new GroupQuotaService(
      {
        chatQuota: {
          getOrCreate: async () => doc,
          compareAndSet: async (next, v) => {
            if (v !== doc.version) return false;
            doc = next;
            return true;
          },
        },
      },
      () => now,
    ),
  };
}
for (const [id, start] of [
  ['same_minute', '2026-12-29T10:00:13.900Z'],
  ['across_minute', '2026-12-29T10:00:59.900Z'],
]) {
  await check('quota.cooldown_' + id, 'user_cooldown', async () => {
    const t = clock(start);
    const request = { chatId: -99, telegramId: 7, passive: false };
    if (!(await t.q.admitConversation(request)).allowed) throw new Error('fixture non valida');
    t.advance(200);
    const second = await t.q.admitConversation(request);
    return second.reason ?? 'allowed';
  });
}
await check('quota.release_yesterday', { items: 1, bytes: 700 }, async () => {
  const t = clock('2026-12-29T22:59:59Z');
  if (!(await t.q.reserveMedia(-99, 500)).allowed) throw new Error('prenotazione A');
  t.advance(2000);
  if (!(await t.q.reserveMedia(-99, 700)).allowed) throw new Error('prenotazione B');
  await t.q.releaseMedia(-99, 500);
  const { daily } = await t.q.getReport(-99);
  return { items: daily.media, bytes: daily.mediaBytes };
});
const passed = checks.filter((c) => c.ok).length;
const summary = { total: checks.length, passed, failed: checks.length - passed };
console.log(JSON.stringify({ summary, checks }, null, 2));
process.exitCode = summary.failed ? 1 : 0;
