import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { whisperSharedLibDirs } from '../src/providers/voice/stt.js';
import { loadEnv } from '../src/config/env.js';
import { resolveVoiceConfig } from '../src/config/index.js';
import { TtsProvider } from '../src/providers/voice/tts.js';
import { voiceCommand } from '../src/telegram/handlers/commands/voice.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import type { ChatContext, Person } from '../src/domain/types.js';

const base = { TELEGRAM_BOT_TOKEN: 't' };

describe('resolveVoiceConfig', () => {
  it('disables TTS/STT when the ffmpeg/whisper binaries are missing', () => {
    const env = loadEnv({
      ...base,
      TTS_ENABLED: 'true',
      TTS_BASE_URL: 'http://x:8880',
      STT_ENABLED: 'true',
      FFMPEG_BIN: '/nonexistent/ffmpeg',
      WHISPER_BIN: '/nonexistent/whisper',
      WHISPER_MODEL: '/nonexistent/model.bin',
    });
    const v = resolveVoiceConfig(env);
    expect(v.tts.enabled).toBe(false); // ffmpeg missing
    expect(v.stt.enabled).toBe(false);
    expect(v.tts.baseUrl).toBe('http://x:8880');
    expect(v.tts.voice).toBe('im_nicola');
  });

  it('defaults voice/model knobs', () => {
    const v = resolveVoiceConfig(loadEnv(base));
    expect(v.tts.model).toBe('tts-1');
    expect(v.tts.tailPaddingMs).toBe(600);
    expect(v.stt.language).toBe('auto');
    expect(v.stt.transcribeAll).toBe(false);
  });
});

describe('TtsProvider', () => {
  it('requests WAV from Kokoro when final Telegram format is opus and ffmpeg is available', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(Buffer.alloc(128), {
        status: 200,
        headers: { 'Content-Type': 'audio/wav' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const tts = new TtsProvider({
      enabled: true,
      baseUrl: 'http://tts.local',
      model: 'tts-1',
      voice: 'im_nicola',
      apiKey: undefined,
      format: 'opus',
      speed: 1,
      maxChars: 600,
      timeoutMs: 100,
      tailPaddingMs: 600,
      autoVoiceProbability: 0,
      replyToVoice: true,
      ffmpegBin: '/bin/true',
      ffmpegAvailable: true,
    });

    await tts.synth('ciao mondo', 'italian');

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.response_format).toBe('wav');

    vi.unstubAllGlobals();
  });
});

const person: Person = { telegramId: 1, userHandle: '@bob' };
const ctx = (over: Partial<ChatContext> = {}): ChatContext => ({
  chatId: -1,
  isGroup: true,
  isBotMentioned: false,
  isGroupAdmin: false,
  isReplyToBot: false,
  ...over,
});
function input(services: unknown, context = ctx()): HandlerInput {
  return {
    services: services as HandlerInput['services'],
    person,
    context,
    message: { messageText: '', timestamp: new Date() },
    args: [],
    botUsername: 'GoonersBot',
    addressed: true,
  };
}

describe('/voice command', () => {
  it('reports unavailable when TTS is off', async () => {
    const services = { tts: { enabled: false } };
    const res = await voiceCommand.handle(input(services));
    expect(res?.text).toBe('voice_unavailable');
  });

  it('voices the replied message', async () => {
    const synth = vi.fn().mockResolvedValue(Buffer.from('OGG'));
    const findByMessageId = vi.fn().mockResolvedValue({ message: { messageText: 'ciao mondo' } });
    const services = {
      tts: { enabled: true, synth },
      getLanguage: () => 'italian',
      storage: { messages: { findByMessageId, getLatest: vi.fn() } },
    };
    const res = await voiceCommand.handle(input(services, ctx({ repliedToMessageId: 42 })));
    expect(findByMessageId).toHaveBeenCalledWith(-1, 42, null);
    expect(synth).toHaveBeenCalledWith('ciao mondo', 'italian');
    expect(res?.audioBuffer).toBeInstanceOf(Buffer);
  });

  it('uses replied Telegram text when the message was never persisted', async () => {
    const synth = vi.fn().mockResolvedValue(Buffer.from('OGG'));
    const findByMessageId = vi.fn();
    const services = {
      tts: { enabled: true, synth },
      getLanguage: () => 'italian',
      storage: { messages: { findByMessageId, getLatest: vi.fn() } },
    };
    const res = await voiceCommand.handle(
      input(
        services,
        ctx({ repliedToMessageId: 42, repliedToText: 'testo direttamente da Telegram' }),
      ),
    );
    expect(findByMessageId).not.toHaveBeenCalled();
    expect(synth).toHaveBeenCalledWith('testo direttamente da Telegram', 'italian');
    expect(res?.audioBuffer).toBeInstanceOf(Buffer);
  });

  it('voices the latest message when used alone', async () => {
    const synth = vi.fn().mockResolvedValue(Buffer.from('OGG'));
    const getLatest = vi.fn().mockResolvedValue({ message: { messageText: 'ultimo' } });
    const services = {
      tts: { enabled: true, synth },
      getLanguage: () => 'italian',
      storage: { messages: { findByMessageId: vi.fn(), getLatest } },
    };
    const res = await voiceCommand.handle(input(services));
    expect(getLatest).toHaveBeenCalledWith(-1, null);
    expect(res?.audioBuffer).toBeInstanceOf(Buffer);
  });

  it('returns voice_none when there is nothing to voice', async () => {
    const services = {
      tts: { enabled: true, synth: vi.fn() },
      getLanguage: () => 'italian',
      storage: {
        messages: { findByMessageId: vi.fn(), getLatest: vi.fn().mockResolvedValue(null) },
      },
    };
    const res = await voiceCommand.handle(input(services));
    expect(res?.text).toBe('voice_none');
  });

  it('returns voice_failed when synthesis returns null', async () => {
    const services = {
      tts: { enabled: true, synth: vi.fn().mockResolvedValue(null) },
      getLanguage: () => 'italian',
      storage: {
        messages: {
          findByMessageId: vi.fn(),
          getLatest: vi.fn().mockResolvedValue({ message: { messageText: 'x' } }),
        },
      },
    };
    const res = await voiceCommand.handle(input(services));
    expect(res?.text).toBe('voice_failed');
  });

  it('discovers sibling whisper.cpp shared library directories for LD_LIBRARY_PATH', () => {
    const root = mkdtempSync(join(tmpdir(), 'goonerbot-whisper-'));
    try {
      const bin = join(root, 'build', 'bin', 'whisper-cli');
      mkdirSync(join(root, 'build', 'bin'), { recursive: true });
      mkdirSync(join(root, 'build', 'src'), { recursive: true });
      mkdirSync(join(root, 'build', 'ggml', 'src'), { recursive: true });
      expect(whisperSharedLibDirs(bin)).toEqual([
        join(root, 'build', 'src'),
        join(root, 'build', 'ggml', 'src'),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
