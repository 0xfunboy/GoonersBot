import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api, Composer, Context } from 'grammy';
import type { IncomingMessage, SpeechResult } from '../src/domain/types.js';
import { MediaProcessor } from '../src/providers/media/index.js';
import {
  SttProvider,
  hasAudiblePcm,
  uncertainSpeech,
  isWhisperNoise,
} from '../src/providers/voice/stt.js';
import {
  appendSpeechWindow,
  formatSpeechText,
  speechUsage,
} from '../src/providers/voice/transcript.js';
import {
  buildIncomingMessage,
  buildIncomingMessageMetadata,
  buildChatContext,
  isBotAddressed,
  MAX_MEDIA_BYTES,
} from '../src/telegram/context.js';
import {
  definiteVoiceRejection,
  directSpeechRequest,
  loadTurnMedia,
  parseSpeechArgs,
  processTurnSpeech,
  speechCaptionTarget,
  routeSpeechCaptions,
  speechResponse,
  transcriptFor,
} from '../src/telegram/speech.js';
import { transcribeCommand, voiceCommand } from '../src/telegram/handlers/commands/voice.js';
import { localizeResponse, sendResponse } from '../src/telegram/render.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import type { LLMProvider } from '../src/providers/llm/types.js';
import { TtsProvider } from '../src/providers/voice/tts.js';
import type { VoiceConfig } from '../src/config/index.js';
import { runCommand } from '../src/telegram/dispatch.js';
import { MessagesRepo } from '../src/storage/repositories/messages.js';
import type { Db } from 'mongodb';

const spoken: SpeechResult = {
  status: 'ok',
  source: 'reply',
  language: 'it',
  text: 'La riunione è alle nove.\nSeconda riga.',
  attempts: 1,
  durationMs: 9000,
  segments: [
    { text: 'La riunione è alle nove.', source: 'reply', startMs: 150, endMs: 1500 },
    { text: 'Seconda riga.', source: 'reply', startMs: 3000, endMs: 8000 },
  ],
};

function turn(media: Partial<IncomingMessage> = {}) {
  const transcribeSpeech = vi.fn(async (_buffer, opts) => ({
    ...spoken,
    source: opts.source,
    segments: spoken.segments.map((item) => ({ ...item, source: opts.source })),
  }));
  const revision = vi.fn().mockResolvedValue(1);
  const getLatest = vi.fn().mockResolvedValue({ message: { messageText: 'ok' } });
  const synth = vi.fn().mockResolvedValue(Buffer.from('voice'));
  const services = {
    media: { canTranscribe: true, canTranscribeRemotely: true, transcribeSpeech },
    storage: { terms: { revision }, messages: { getLatest } },
    isApproved: () => true,
    tts: { enabled: true, synth },
    getLanguage: () => 'italian',
  };
  const input: HandlerInput = {
    services: services as unknown as HandlerInput['services'],
    message: { messageText: 'trascrivi', timestamp: new Date(), ...media },
    context: {
      chatId: 15,
      messageId: 8,
      repliedToTelegramId: 15,
      repliedToMessageId: 5,
      isGroup: false,
      isGroupAdmin: false,
      isReplyToBot: false,
      isBotMentioned: false,
    },
    person: { telegramId: 15, userHandle: '@a' },
    args: [],
    botUsername: 'bot',
    addressed: true,
  };
  return { input, revision, transcribeSpeech, getLatest, synth };
}

afterEach(() => vi.unstubAllGlobals());

describe('Telegram speech ingress', () => {
  it.each(['audio', 'video', 'video_note', 'voice', 'animation'])(
    'requires the quoted %s author’s consent before download for ordinary dialogue and visual requests',
    async (kind) => {
      const getFile = vi.fn();
      const ctx = {
        message: {
          message_id: 4,
          text: 'descrivi cosa succede',
          reply_to_message: { from: { id: 99 }, [kind]: { file_id: 'foreign' } },
        },
        api: { getFile },
      } as unknown as Context;
      const { input, revision } = turn(buildIncomingMessageMetadata(ctx));
      input.context.repliedToTelegramId = 99;
      revision.mockImplementation(async (id: number) => (id === 99 ? null : 1));
      const blocked = await loadTurnMedia(ctx, input, { voice: kind !== 'video', image: true });
      expect(blocked).toEqual({ text: 'stt_revoked' });
      expect(getFile).not.toHaveBeenCalled();
      expect(input.message.repliedAudioBuffer).toBeUndefined();
      expect(input.message.repliedVideoBuffer).toBeUndefined();
    },
  );
  it('discards the downloaded quote if consent changed and does not infer a forwarded author’s consent', async () => {
    const getFile = vi.fn().mockResolvedValue({ file_path: 'video/1' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('video')),
    );
    const ctx = {
      message: {
        text: 'riassumi il contenuto',
        reply_to_message: {
          from: { id: 99 },
          document: { file_id: 'foreign', mime_type: 'video/mp4' },
        },
      },
      api: { getFile },
    } as unknown as Context;
    const { input, revision } = turn(buildIncomingMessageMetadata(ctx));
    input.context.repliedToTelegramId = 99;
    let turns = 0;
    revision.mockImplementation(async (id: number) => (id === 99 ? ++turns : 1));
    expect(await loadTurnMedia(ctx, input, { voice: true, image: true })).toEqual({
      text: 'stt_revoked',
    });
    expect(getFile).toHaveBeenCalledOnce();
    expect(input.message.repliedVideoBuffer).toBeUndefined();
    Object.assign(ctx.message!.reply_to_message!, { forward_origin: { type: 'hidden_user' } });
    revision.mockResolvedValue(1);
    expect(await loadTurnMedia(ctx, input, { voice: true, image: true })).toEqual({
      text: 'stt_revoked',
    });
    expect(getFile).toHaveBeenCalledOnce();
  });
  it('excludes quoted sender, media, reply target and bot addressing across topics', async () => {
    const getFile = vi.fn();
    const chat = { id: -123, type: 'supergroup' };
    const ctx = {
      chat,
      me: { id: 5 },
      message: {
        chat,
        message_id: 7,
        message_thread_id: 8,
        reply_to_message: {
          chat,
          from: { id: 5, is_bot: true },
          message_thread_id: 9,
          message_id: 6,
          caption: 'other',
          voice: { file_id: 'foreign' },
        },
      },
      api: { getFile },
    } as unknown as Context;
    expect(isBotAddressed(ctx, 'bot').replyToBot).toBe(false);
    const context = await buildChatContext(ctx, 'bot');
    expect(context?.threadId).toBe(8);
    expect(context?.repliedToMessageId).toBeUndefined();
    expect(context?.repliedToTelegramId).toBeUndefined();
    expect(context?.repliedToText).toBeUndefined();
    expect(
      (await buildIncomingMessage(ctx, { voice: true, image: true })).repliedMediaKind,
    ).toBeUndefined();
    expect(getFile).not.toHaveBeenCalled();
    ctx.message!.reply_to_message!.message_thread_id = 8;
    expect((await buildChatContext(ctx, 'bot'))?.repliedToMessageId).toBe(6);
  });
  it('consumes audio + command caption once and never falls through to dialogue', async () => {
    const bot = new Composer<Context>();
    const command = vi.fn().mockResolvedValue(undefined);
    const dialogue = vi.fn().mockResolvedValue(undefined);
    routeSpeechCaptions(bot, 'bot', command);
    bot.on(['message:caption', 'message:audio'], dialogue);
    const dispatch = async (caption: string) => {
      const context = new Context(
        {
          update_id: 1,
          message: {
            from: { id: 7, is_bot: false, first_name: 'A' },
            chat: { id: 7, type: 'private', first_name: 'A' },
            message_id: 4,
            date: 1,
            caption,
            audio: { duration: 3, file_id: 'a', file_unique_id: 'u' },
          },
        },
        new Api('synthetic'),
        { id: 5, username: 'bot' } as Context['me'],
      );
      await bot.middleware()(context, async () => undefined);
    };
    await dispatch('/stt srt');
    await dispatch('/stt@OtherBot');
    expect(command).toHaveBeenCalledOnce();
    expect(dialogue).not.toHaveBeenCalled();
    await dispatch('domanda sul file');
    expect(dialogue).toHaveBeenCalledOnce();
  });
  it.each([
    ['audio/ogg', 'audio.ogg', 'audio'],
    ['audio/mpeg', 'song.mp3', 'audio'],
    ['video/mp4', 'clip.mp4', 'video'],
    [undefined, 'clip.mov', 'video'],
    ['application/octet-stream', 'voice.ogg', 'audio'],
  ])(
    'classifies current and quoted files identically (%s, %s)',
    async (mime_type, file_name, kind) => {
      const document = { mime_type, file_name, file_id: 'one' };
      const getFile = vi.fn().mockResolvedValue({ file_path: 'audio/1' });
      const ctx = {
        message: { document, reply_to_message: { document } },
        api: { getFile },
      } as unknown as Context;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('ABC')),
      );
      const metadata = buildIncomingMessageMetadata(ctx);
      expect(metadata).toMatchObject({ currentMediaKind: kind, repliedMediaKind: kind });
      expect(getFile).not.toHaveBeenCalled();
      const message = await buildIncomingMessage(ctx, {
        voice: true,
        image: false,
        documents: true,
      });
      expect(message.audioBuffer?.toString()).toBe('ABC');
      expect((message.repliedAudioBuffer ?? message.repliedVideoBuffer)?.toString()).toBe('ABC');
      expect(message.attachments).toBeUndefined();
      expect(getFile).toHaveBeenCalledTimes(2);
    },
  );
  it('does not fetch ignored replies or oversized files', async () => {
    const getFile = vi.fn();
    const ctx = {
      message: {
        voice: { file_id: 'a', file_size: MAX_MEDIA_BYTES + 1 },
        reply_to_message: { voice: { file_id: 'b' } },
      },
      api: { getFile },
    } as unknown as Context;
    const message = await buildIncomingMessage(ctx, {
      voice: true,
      image: false,
      skipReplyMedia: true,
    });
    expect(message.currentMediaTooLarge).toBe(true);
    expect(getFile).not.toHaveBeenCalled();
    expect((await transcribeCommand.handle(turn(message).input))?.text).toBe('stt_too_large');
  });
  it('routes captions explicitly and respects the destination', () => {
    expect(speechCaptionTarget('/stt srt', 'MyBot')).toBe('self');
    expect(speechCaptionTarget('/trascrivi@MyBot txt', 'mybot')).toBe('self');
    expect(speechCaptionTarget('/transcribe@OtherBot', 'mybot')).toBe('foreign');
    expect(speechCaptionTarget('test /stt', 'mybot')).toBeUndefined();
    expect(speechCaptionTarget('/sttwhatever', 'mybot')).toBeUndefined();
  });
  it('preserves caption args and declines the file before getFile when admission fails', async () => {
    const { input, transcribeSpeech } = turn();
    const getFile = vi.fn().mockResolvedValue({ file_path: 'voice/file' });
    const replyWithDocument = vi.fn().mockResolvedValue({ message_id: 97 });
    const ctx = {
      from: { id: 15, username: 'alice' },
      chat: { id: 15, type: 'private' },
      message: { message_id: 8, caption: '/stt srt', voice: { file_id: 'a' } },
      api: { getFile },
      reply: vi.fn(),
      replyWithDocument,
    } as unknown as Context;
    const admitConversation = vi
      .fn()
      .mockResolvedValueOnce({ allowed: false })
      .mockResolvedValue({ allowed: true });
    const record = vi.fn().mockResolvedValue(undefined);
    const services = Object.assign(input.services, {
      commandRateLimit: { tryAcquire: () => true },
      initializeContext: vi.fn(),
      permissions: { checkAll: () => true },
      terms: { hasDeclined: () => false, hasAccepted: () => true },
      bypassesGroupPlan: () => false,
      usage: { isUnderLimit: () => true, record },
      quota: { admitConversation, recordLlmTokens: vi.fn().mockResolvedValue(undefined) },
      localizer: { t: (key: string) => key },
      planForTurn: () => ({ id: 'free' }),
      modelForPlan: () => '',
      config: { llm: {} },
      llm: { name: 'mock' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('audio')),
    );
    await runCommand(ctx, transcribeCommand, { services, botUsername: 'bot' });
    expect(getFile).not.toHaveBeenCalled();
    await runCommand(ctx, transcribeCommand, { services, botUsername: 'bot' });
    expect(getFile).toHaveBeenCalledOnce();
    expect(transcribeSpeech).toHaveBeenCalledOnce();
    expect(replyWithDocument).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'transcript.srt' }),
      expect.anything(),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ transcriptionCalls: 1, audioSeconds: 9, points: 500 }),
    );
  });
});

describe('speech contracts', () => {
  it('passes only an explicit local language to recognition and accepts one consistent output mode', async () => {
    expect(parseSpeechArgs(['IT', 'srt'])).toEqual({ language: 'it', format: 'srt' });
    expect(parseSpeechArgs(['vtt', 'auto'])).toEqual({ language: 'auto', format: 'vtt' });
    expect(parseSpeechArgs(['es', '02:15'])).toEqual({ language: 'es', at: 135000 });
    expect(parseSpeechArgs(['00:05', 'en'])).toEqual({ language: 'en', at: 5000 });
    expect(parseSpeechArgs(['remote', 'txt'])).toEqual({ remote: true, format: 'txt' });
    for (const args of [
      ['it', 'auto'],
      ['it', 'it'],
      ['fr'],
      ['en', 'srt', '01:45'],
      ['remoto', 'es'],
      ['auto', 'remote'],
      ['remoto', 'srt'],
      ['remote', '01:03'],
    ]) {
      expect(parseSpeechArgs(args)).toBeNull();
    }
    const { input, transcribeSpeech } = turn({
      currentMediaKind: 'voice',
      audioBuffer: Buffer.from('voice'),
    });
    input.args = ['it', 'srt'];
    expect((await transcribeCommand.handle(input))?.documentFilename).toBe('transcript.srt');
    expect(transcribeSpeech.mock.calls[0]?.[1]).toMatchObject({ language: 'it', mode: 'local' });
    const noOverride = turn({ currentMediaKind: 'voice', audioBuffer: Buffer.from('voice') });
    await transcribeCommand.handle(noOverride.input);
    expect(noOverride.transcribeSpeech.mock.calls[0]?.[1]).not.toHaveProperty('language');
  });
  it('returns engine text without generation, preserving source and multiline data', async () => {
    const { input, transcribeSpeech } = turn({
      repliedAudioBuffer: Buffer.from('abc'),
      repliedMediaKind: 'voice',
    });
    const response = await transcribeCommand.handle(input);
    expect(response?.rawText).toContain(spoken.text);
    expect(response?.textFormat).toBe('plain');
    expect(transcribeSpeech).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: 'reply',
        messageId: 5,
        speakerTelegramId: 15,
        mode: 'local',
      }),
    );
    expect(input.message.messageText).toBe('trascrivi');
    await transcriptFor(input, 'reply');
    expect(transcribeSpeech).toHaveBeenCalledOnce();
    expect(speechUsage(input.message)).toEqual({ transcriptionCalls: 1, audioSeconds: 9 });
  });
  it('keeps current and quoted sources separate, skipping reprocessing', async () => {
    const { input, transcribeSpeech } = turn({
      messageText: 'confronta entrambi',
      audioBuffer: Buffer.from('a'),
      repliedAudioBuffer: Buffer.from('b'),
    });
    await processTurnSpeech(input, 'italian', true);
    expect(transcribeSpeech).toHaveBeenCalledTimes(2);
    expect(speechUsage(input.message)).toEqual({ transcriptionCalls: 2, audioSeconds: 18 });
    expect(input.message.speechSegments?.map((item) => item.source)).toEqual([
      'current',
      'current',
      'reply',
      'reply',
    ]);
    expect(input.message.messageText).toBe('confronta entrambi');
  });
  it('blocks remote mode for another actor or a forward, allows one explicit private request', async () => {
    const { input, transcribeSpeech } = turn({
      repliedMediaKind: 'voice',
      repliedAudioBuffer: Buffer.from('a'),
    });
    input.args = ['remoto'];
    input.context.repliedToTelegramId = 7;
    expect((await transcribeCommand.handle(input))?.text).toBe('stt_remote_forbidden');
    input.context.repliedToTelegramId = 15;
    input.message.repliedMediaForwarded = true;
    expect((await transcribeCommand.handle(input))?.text).toBe('stt_remote_forbidden');
    expect(transcribeSpeech).not.toHaveBeenCalled();
    input.message.repliedMediaForwarded = false;
    await transcribeCommand.handle(input);
    expect(transcribeSpeech).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: 'remote' }),
    );
  });
  it('checks both consent revisions and cannot reuse permission after a revoke/re-accept', async () => {
    const { input, transcribeSpeech, revision } = turn({
      repliedMediaKind: 'voice',
      repliedAudioBuffer: Buffer.from('a'),
    });
    input.context.repliedToTelegramId = 7;
    await transcribeCommand.handle(input);
    const verify = transcribeSpeech.mock.calls[0]![1].allowed;
    expect(await verify()).toBe(true);
    revision.mockImplementation(async (id: number) => (id === 7 ? 2 : 1));
    expect(await verify()).toBe(false);
  });
  it('stops on silence or short uncertain words without passing them downstream', async () => {
    const { input, transcribeSpeech } = turn({
      currentMediaKind: 'voice',
      messageText: '',
      audioBuffer: Buffer.from('a'),
    });
    transcribeSpeech.mockResolvedValueOnce({
      ...spoken,
      status: 'uncertain',
      source: 'current',
      text: 'See.',
    });
    const reply = await processTurnSpeech(input, 'italian', false);
    expect(reply?.rawText).toContain('incerta');
    expect(input.message.speechSegments).toBeUndefined();
    expect(input.message.messageText).toBe('');
    expect(hasAudiblePcm(Buffer.alloc(96000))).toBe(false);
    expect(uncertainSpeech('See.', 950)).toBe(true);
    expect(uncertainSpeech('Una frase in chiaro', 4500, 0.3)).toBe(true);
    expect(isWhisperNoise('grazie grazie grazie')).toBe(true);
  });
  it('does not send audio after local silence or when only remote is configured', async () => {
    const transcribeAudio = vi.fn();
    const llm = {
      capabilities: { transcription: true },
      transcribeAudio,
    } as unknown as LLMProvider;
    const processor = new MediaProcessor(llm, {
      enabled: true,
      transcribe: async () => null,
    } as unknown as SttProvider);
    expect(await processor.transcribeVoice(Buffer.from('abc'), 'audio/ogg')).toBeNull();
    const disabled = new SttProvider({ enabled: false, timeoutMs: 1000 } as VoiceConfig['stt']);
    const remoteOnly = new MediaProcessor(llm, disabled, {
      available: true,
      bin: 'ffmpeg',
      timeoutMs: 1000,
    });
    expect(
      (await remoteOnly.transcribeSpeech(Buffer.from('x'), { source: 'current' })).status,
    ).toBe('unsupported');
    expect(
      (
        await remoteOnly.transcribeSpeech(Buffer.from('x'), {
          source: 'current',
          mode: 'remote',
          allowed: async () => false,
        })
      ).status,
    ).toBe('cancelled');
    expect(transcribeAudio).not.toHaveBeenCalled();
  });
  it('keeps real timestamps only and exports a Telegram document', async () => {
    const { input } = turn();
    expect(formatSpeechText(spoken, 'srt')).toContain('00:00:00,150 --> 00:00:01,500');
    expect(formatSpeechText(spoken, 'vtt')).toContain('WEBVTT\n\n1\n00:00:00.150');
    expect(speechResponse(spoken, { at: 3000 }, 'italian').rawText).toContain('Seconda riga');
    expect(speechResponse(spoken, { at: 1800 }, 'italian').text).toBe('stt_gap');
    expect(speechResponse({ ...spoken, segments: [] }, { format: 'vtt' }, 'italian').text).toBe(
      'stt_untimed',
    );
    const data = await localizeResponse(
      input.services,
      15,
      speechResponse(spoken, { format: 'txt' }, 'italian'),
    );
    expect(data.documentBuffer?.toString()).toBe(spoken.text);
    const replyWithDocument = vi.fn().mockResolvedValue({ message_id: 8 });
    await sendResponse({ replyWithDocument } as unknown as Context, data);
    expect(replyWithDocument).toHaveBeenCalledOnce();
  });
  it('does not bypass compound requests and does not invent an instant', () => {
    expect(directSpeechRequest('@goonersbot che cosa dice al minuto due?')).toEqual({ at: 120000 });
    expect(directSpeechRequest('trascrivi, traduci e inviami un vocale')).toBeUndefined();
    expect(parseSpeechArgs(['02:15'])).toEqual({ at: 135000 });
    expect(parseSpeechArgs(['02:61'])).toBeNull();
    expect(parseSpeechArgs(['01:61:01'])).toBeNull();
    expect(parseSpeechArgs(['txt', 'vtt'])).toBeNull();
    const parts = [...spoken.segments];
    appendSpeechWindow(
      parts,
      [{ source: 'reply', text: 'Seconda riga. Poi sì.', startMs: 7100, endMs: 9700 }],
      8000,
    );
    expect(parts.at(-1)?.text).toBe('Poi sì.');
    const separated = [...spoken.segments];
    appendSpeechWindow(
      separated,
      [{ source: 'reply', text: 'Seconda riga.', startMs: 8_500, endMs: 9_000 }],
      10_000,
    );
    expect(separated).toHaveLength(3);
  });
  it.each([null, 41])('scopes the /voice source to the current topic %s', async (id) => {
    const { input } = turn();
    input.context.threadId = id ?? undefined;
    input.context.repliedToMessageId = undefined;
    const findOne = vi.fn().mockResolvedValue(null);
    const repo = new MessagesRepo({ collection: () => ({ findOne }) } as unknown as Db, 1, 1);
    input.services.storage.messages.getLatest = repo.getLatest.bind(repo);
    await voiceCommand.handle(input);
    expect(findOne).toHaveBeenCalledWith({ chatId: 15, telegramTopicId: id }, expect.anything());
  });
  it('rejects multipart TTS without FFmpeg and retries as text only on a definite rejection', async () => {
    const tts = new TtsProvider({
      enabled: true,
      baseUrl: 'https://mock.invalid',
      maxChars: 600,
      timeoutMs: 1000,
      format: 'opus',
      ffmpegAvailable: false,
    } as VoiceConfig['tts']);
    const ogg = Buffer.alloc(1200);
    ogg.write('OggS');
    ogg.write('OpusHead', 28);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(ogg)),
    );
    for (const n of [599, 600]) expect(await tts.synth('a'.repeat(n))).not.toBeNull();
    expect(await tts.synth('a'.repeat(601))).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.alloc(1200))),
    );
    expect(await tts.synth('Invalid audio must not be sent')).toBeNull();
    expect(definiteVoiceRejection({ error_code: 400 })).toBe(true);
    expect(definiteVoiceRejection({ error_code: 408 })).toBe(false);
    expect(definiteVoiceRejection(new Error('timeout'))).toBe(false);
  });
});

describe('consent continuity in the foreground', () => {
  it('drops a provider result if the author revokes after the final callback', async () => {
    const { input, revision, transcribeSpeech } = turn({
      messageText: 'confronta entrambi',
      repliedAudioBuffer: Buffer.from('x'),
      repliedMediaKind: 'voice',
    });
    input.context.repliedToTelegramId = 7;
    transcribeSpeech.mockImplementationOnce(async (_buffer, opts) => {
      expect(await opts.allowed()).toBe(true);
      revision.mockImplementation(async (id: number) => (id === 7 ? null : 1));
      return spoken;
    });
    const result = await processTurnSpeech(input, 'italian', true);
    expect(result?.text).toBe('stt_revoked');
    expect(input.message.speechSegments).toBeUndefined();
    expect(input.message.speechResults).toBeUndefined();
    expect(input.message.repliedAudioBuffer).toBeUndefined();
  });
  it('does not reuse text from a previous consent revision in one update', async () => {
    const { input, revision, transcribeSpeech } = turn({
      repliedAudioBuffer: Buffer.from('x'),
      repliedMediaKind: 'voice',
    });
    input.context.repliedToTelegramId = 7;
    expect((await transcriptFor(input, 'reply')).text).toBe(spoken.text);
    revision.mockImplementation(async (id: number) => (id === 7 ? 2 : 1));
    expect(await transcriptFor(input, 'reply')).toMatchObject({
      status: 'cancelled',
      cause: 'revoked',
      text: '',
    });
    expect(input.message.speechResults).toBeUndefined();
    expect(transcribeSpeech).toHaveBeenCalledOnce();
  });
  it('cannot rebind a downloaded reply after revoke and re-accept', async () => {
    const { input, revision, transcribeSpeech } = turn();
    input.context.repliedToTelegramId = 7;
    const ctx = {
      message: { reply_to_message: { from: { id: 7 }, voice: { file_id: 'mock' } } },
      api: { getFile: async () => ({ file_path: 'voice.ogg' }) },
    } as unknown as Context;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('audio')),
    );
    expect(await loadTurnMedia(ctx, input, { voice: true, image: true })).toBeUndefined();
    revision.mockImplementation(async (id: number) => (id === 7 ? 2 : 1));
    expect(await transcriptFor(input, 'reply')).toMatchObject({
      status: 'cancelled',
      cause: 'revoked',
    });
    expect(transcribeSpeech).not.toHaveBeenCalled();
  });
});
