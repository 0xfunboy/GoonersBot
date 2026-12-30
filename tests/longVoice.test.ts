import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtsProvider, synthesisBudgetMs } from '../src/providers/voice/tts.js';
import { voiceCommand } from '../src/telegram/handlers/commands/voice.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import { runProcessChecked } from '../src/utils/process.js';

const ffmpeg = '/usr/bin/ffmpeg';
const ffprobe = '/usr/bin/ffprobe';
const rate = 24_000;
const toneSamples = rate * 0.3;
const tailPaddingMs = 600;
const sentences = [
  'Il primo segmento apre la lettura del nostro commento.',
  'Il secondo segmento racconta la parte più importante.',
  'Il terzo segmento contiene le ultime parole del testo.',
];
const comment = sentences.join(' ');

function provider(maxChars = 80, ffmpegAvailable = true) {
  return new TtsProvider({
    enabled: true,
    baseUrl: 'http://tts.invalid',
    model: 'tts-1',
    voice: 'im_nicola',
    apiKey: undefined,
    format: 'opus',
    speed: 1,
    maxChars,
    timeoutMs: 5000,
    tailPaddingMs,
    autoVoiceProbability: 0,
    replyToVoice: true,
    ffmpegBin: ffmpeg,
    ffmpegAvailable,
  });
}

/** Mono PCM16 at the native Kokoro sample rate, with a different test tone for each sentence. */
function wavResponse(hz: number) {
  const wav = Buffer.alloc(44 + toneSamples * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(toneSamples * 2, 40);
  for (let i = 0; i < toneSamples; i++) {
    wav.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
  }
  return new Response(new Uint8Array(wav), { headers: { 'Content-Type': 'audio/wav' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('long voice comments', () => {
  it('reserves time for 12 slow parts plus finalization and respects the action deadline', () => {
    expect(synthesisBudgetMs(12, 30000)).toBeGreaterThan(12 * 30000);
    expect(synthesisBudgetMs(400, 30000)).toBeLessThan(900000);
  });
  it('reports the assembly boundary without sending an incomplete note', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const tts = provider(600, false);
    expect(tts.requiresAssembly('a'.repeat(600))).toBe(false);
    expect(tts.requiresAssembly('a'.repeat(601))).toBe(true);
    const reply = await voiceCommand.handle({
      services: { tts },
      context: { repliedToText: 'a'.repeat(601) },
    } as unknown as HandlerInput);
    expect(reply).toEqual({ text: 'voice_requires_assembly' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.skipIf(!existsSync(ffmpeg))(
    'negotiates Opus after a format rejection and uses it for the remaining parts',
    async () => {
      const formats: string[] = [];
      const one = await wavResponse(400).arrayBuffer();
      const { stdout: opus } = await runProcessChecked(
        ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-c:a',
          'libopus',
          '-f',
          'ogg',
          'pipe:1',
        ],
        { input: Buffer.from(one), collectStdout: true, timeoutMs: 5000 },
        'opus-test',
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, options: RequestInit) => {
          const format = JSON.parse(String(options.body)).response_format;
          formats.push(format);
          return format === 'wav'
            ? new Response(null, { status: 415 })
            : new Response(new Uint8Array(opus));
        }),
      );
      expect(await provider().synth(comment)).toBeInstanceOf(Buffer);
      expect(formats).toEqual(['wav', 'opus', 'opus', 'opus']);
    },
    15000,
  );

  it('passes the entire quoted Telegram comment past the 600-character part boundary', async () => {
    const text = (comment + ' ').repeat(4) + 'Fine del commento.';
    expect(text.length).toBeGreaterThan(600);
    const tts = provider(600);
    const ogg = Buffer.from('OggS');
    const synth = vi.spyOn(tts, 'synth').mockResolvedValue(ogg);
    const services = {
      tts,
      getLanguage: () => 'italian',
      config: { voice: { tts: { maxChars: 600 } } },
    };
    const response = await voiceCommand.handle({
      services: services as unknown as HandlerInput['services'],
      context: {
        chatId: -1,
        isGroup: true,
        isGroupAdmin: false,
        isBotMentioned: false,
        isReplyToBot: false,
        repliedToMessageId: 42,
        repliedToText: text,
      },
      person: { telegramId: 1, userHandle: '@bob' },
      message: { messageText: '/voice', timestamp: new Date() },
      args: [],
      botUsername: 'GoonersBot',
      addressed: true,
    });
    expect(synth).toHaveBeenCalledTimes(1);
    expect(synth).toHaveBeenCalledWith(text, 'italian');
    expect(response?.audioBuffer).toBe(ogg);
  });

  it.skipIf(!existsSync(ffmpeg))(
    'discards the first part and stops when the second request fails',
    async () => {
      const request = vi
        .fn()
        .mockResolvedValueOnce(wavResponse(400))
        .mockResolvedValueOnce(new Response(null, { status: 502 }));
      vi.stubGlobal('fetch', request);
      await expect(provider().synth(comment, 'italian')).resolves.toBeNull();
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it.skipIf(!existsSync(ffmpeg))(
    'propagates cancellation to the in-flight second request and returns no partial voice',
    async () => {
      const controller = new AbortController();
      let activeSignal: AbortSignal | undefined;
      const request = vi
        .fn()
        .mockResolvedValueOnce(wavResponse(400))
        .mockImplementationOnce(async (_url, init) => {
          activeSignal = init.signal;
          controller.abort();
          activeSignal?.throwIfAborted();
          return wavResponse(800);
        });
      vi.stubGlobal('fetch', request);
      await expect(provider().synth(comment, 'italian', controller.signal)).resolves.toBeNull();
      expect(activeSignal?.aborted).toBe(true);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it.skipIf(!existsSync(ffmpeg))(
    'encodes a single Ogg/Opus stream with every tone in order and one silent tail',
    async () => {
      const tones = [400, 800, 1200];
      const inputs: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: RequestInit) => {
          const { input, response_format } = JSON.parse(String(init.body));
          expect(response_format).toBe('wav');
          inputs.push(input);
          return wavResponse(tones[sentences.indexOf(input)]!);
        }),
      );
      const ogg = await provider().synth(comment, 'italian');
      expect(inputs).toEqual(sentences);
      expect(ogg).toBeInstanceOf(Buffer);
      if (!ogg) throw new Error('Expected a complete voice note');
      expect(ogg.toString('ascii', 0, 4)).toBe('OggS');
      expect(ogg.indexOf('OpusHead')).toBeGreaterThan(0);
      expect(ogg.lastIndexOf('OpusHead')).toBe(ogg.indexOf('OpusHead'));
      const opts = { input: ogg, collectStdout: true, timeoutMs: 5000 };
      if (existsSync(ffprobe)) {
        const probe = await runProcessChecked(
          ffprobe,
          [
            '-v',
            'error',
            '-show_entries',
            'stream=codec_name,channels,sample_rate',
            '-of',
            'json',
            'pipe:0',
          ],
          opts,
          'ffprobe',
        );
        expect(JSON.parse(probe.stdout.toString()).streams).toEqual([
          { codec_name: 'opus', channels: 1, sample_rate: '48000' },
        ]);
      }
      const { stdout: pcm } = await runProcessChecked(
        ffmpeg,
        ['-v', 'error', '-i', 'pipe:0', '-ar', String(rate), '-ac', '1', '-f', 's16le', 'pipe:1'],
        opts,
        'ffmpeg',
      );
      const endOfSpeech = tones.length * toneSamples;
      const expectedSamples = endOfSpeech + (rate * tailPaddingMs) / 1000;
      expect(Math.abs(pcm.length / 2 - expectedSamples)).toBeLessThan(rate * 0.01);
      // Measure both ends of each tone. Hysteresis ignores small Opus artifacts near zero.
      for (const [part, hz] of tones.entries()) {
        for (const offset of [0.025, 0.175]) {
          const start = part * toneSamples + offset * rate;
          let cycles = 0;
          let negative = false;
          for (let i = start; i < start + rate / 10; i++) {
            const sample = pcm.readInt16LE(2 * i);
            if (sample < -1000) negative = true;
            if (negative && sample > 1000) {
              negative = false;
              cycles++;
            }
          }
          expect(Math.abs(cycles - hz / 10)).toBeLessThanOrEqual(1);
        }
      }
      let peak = 0;
      for (let i = endOfSpeech + 0.05 * rate; i < pcm.length / 2; i++) {
        peak = Math.max(peak, Math.abs(pcm.readInt16LE(2 * i)));
      }
      expect(peak).toBeLessThan(100);
    },
    20_000,
  );
});
