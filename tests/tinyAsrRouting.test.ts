import { writeFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { speechPcmWindow } from '../src/providers/voice/ffmpeg.js';
import { SttProvider, type SpeechCheckpoint } from '../src/providers/voice/stt.js';
import { runProcessChecked } from '../src/utils/process.js';

vi.mock('../src/providers/voice/ffmpeg.js', () => ({ speechPcmWindow: vi.fn() }));
vi.mock('../src/utils/process.js', () => ({ runProcessChecked: vi.fn() }));

const tinyAsr = { bin: '/mock/tinyasr', directory: '/mock/packs', version: 'test' };
const whisperBin = '/mock/whisper';
const audio = Buffer.from('original encoded audio');
const source = { source: 'reply', messageId: 80, speakerTelegramId: 11 } as const;
const pcm = Buffer.alloc(2_000 * 32, Buffer.from([0, 4, 0, 0]));
const ok = 'ok\tit\t0.92\n0\t100\t0\tCiao\n110\t400\t0\tmondo!\n';
const unsupported = 'unsupported\tfr\n';
const result = (line: string) => ({ code: 0, stdout: Buffer.from(line), stderr: '' });
const run = vi.mocked(runProcessChecked);
const decode = vi.mocked(speechPcmWindow);
const binaries = () => run.mock.calls.map(([bin]) => bin);

function provider(
  engine: 'tinyasr' | 'auto' | 'whisper',
  whisperAvailable = true,
  language = 'auto',
) {
  const config = {
    enabled: true,
    transcribeAll: false,
    ffmpegBin: '/mock/ffmpeg',
    language,
    threads: 2,
    timeoutMs: 3000,
    tinyAsr,
    engine,
    whisperAvailable,
    whisperBin,
    whisperModel: 'test-model',
  };
  return new SttProvider(config);
}

beforeEach(() => {
  decode.mockReset().mockResolvedValue(pcm);
  run.mockReset().mockImplementation(async (bin, args) => {
    if (bin === tinyAsr.bin) return result(ok);
    if (bin !== whisperBin) throw new Error('Unexpected speech binary');
    const stem = args.indexOf('-of');
    if (stem < 0 || !args[stem + 1]) throw new Error('Missing Whisper output file');
    await writeFile(
      args[stem + 1] + '.json',
      JSON.stringify({
        result: { language: 'fr' },
        transcription: [{ text: 'Bonjour ici', offsets: { from: 1600, to: 1850 } }],
      }),
    );
    return result('');
  });
});

describe('local speech engine selection', () => {
  it('passes raw PCM, requested language and CPU budget to TinyASR and preserves provenance', async () => {
    const stt = provider('tinyasr', false);
    const response = await stt.transcribeDetailed(audio, { ...source, language: 'it' });
    expect(response).toMatchObject({
      provider: 'local',
      engine: 'tinyasr',
      status: 'ok',
      language: 'it',
      attempts: 1,
      providerCalls: 1,
      durationMs: 2000,
    });
    expect(response.text.replace(/\s+/g, ' ')).toBe('Ciao mondo!');
    expect(response.segments[0]).toMatchObject({ ...source, startMs: 0 });
    expect(response.segments.at(-1)).toMatchObject({ ...source, endMs: 400 });
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(
      tinyAsr.bin,
      [tinyAsr.directory, 'it', '2'],
      expect.objectContaining({
        collectStdout: true,
        signal: expect.any(AbortSignal),
        input: expect.any(Buffer),
      }),
      'tinyasr',
    );
    expect(run.mock.calls[0]![2].input?.equals(pcm)).toBe(true);
  });

  it('uses a single local fallback for ambiguous language detection, with no second admission', async () => {
    const unsure = result(ok.replace('0.92', '0.22'));
    run.mockResolvedValueOnce(unsure);
    const strict = await provider('tinyasr').transcribeDetailed(audio, source);
    expect(strict).toMatchObject({ status: 'uncertain', engine: 'tinyasr', text: 'Ciao mondo!' });
    run.mockResolvedValueOnce(unsure);
    expect(await provider('auto').transcribeDetailed(audio, source)).toMatchObject({
      status: 'ok',
      engine: 'whisper',
      providerCalls: 2,
      attempts: 1,
    });
    expect(binaries()).toEqual([tinyAsr.bin, tinyAsr.bin, whisperBin]);
  });

  it('never retries a malformed response or returns partial transcript data', async () => {
    run.mockResolvedValueOnce(result(ok + 'private'));
    const response = await provider('auto').transcribeDetailed(audio, source);
    expect(response).toMatchObject({ status: 'failed', text: '', segments: [] });
    expect(binaries()).toEqual([tinyAsr.bin]);
  });

  it('uses TinyASR first in auto mode, then Whisper for a missing language pack', async () => {
    run.mockResolvedValueOnce(result(unsupported));
    const response = await provider('auto').transcribeDetailed(audio, source);
    expect(binaries()).toEqual([tinyAsr.bin, whisperBin]);
    expect(run.mock.calls[0]![1]).toEqual([tinyAsr.directory, 'auto', '2']);
    expect(response).toMatchObject({
      provider: 'local',
      engine: 'whisper',
      language: 'fr',
      status: 'ok',
      text: 'Bonjour ici',
      attempts: 1,
    });
    expect(decode).toHaveBeenCalledOnce();
  });

  it.each([
    ['tinyasr', true],
    ['auto', false],
  ] as const)(
    'reports an unsupported language in %s mode with Whisper availability %s',
    async (engine, available) => {
      run.mockResolvedValueOnce(result(unsupported));
      const response = await provider(engine, available).transcribeDetailed(audio, source);
      expect(response).toMatchObject({
        status: 'unsupported',
        cause: 'language',
        text: '',
        segments: [],
      });
      expect(binaries()).toEqual([tinyAsr.bin]);
    },
  );

  it('recognizes full names and upper-case legacy STT_LANGUAGE values', async () => {
    for (const [language, code] of [
      ['ITALIAN', 'it'],
      ['AUTO', 'auto'],
      ['EN', 'en'],
    ] as const) {
      await provider('auto', true, language).transcribeDetailed(audio, source);
      expect(run.mock.calls.at(-1)?.[1][1]).toBe(code);
    }
    await provider('auto', true, 'french').transcribeDetailed(audio, source);
    expect(binaries()).toEqual([tinyAsr.bin, tinyAsr.bin, tinyAsr.bin, whisperBin]);
    expect(run.mock.calls.at(-1)?.[1]).toContain('french');
    expect(
      await provider('tinyasr', false, 'french').transcribeDetailed(audio, source),
    ).toMatchObject({
      status: 'unsupported',
      cause: 'language',
      attempts: 0,
    });
  });
  it('honors explicit Whisper mode when both engines are present', async () => {
    const response = await provider('whisper').transcribeDetailed(audio, source);
    expect(response).toMatchObject({ status: 'ok', engine: 'whisper' });
    expect(binaries()).toEqual([whisperBin]);
  });

  it.each([
    ['timed out', 'timeout'],
    ['engine unavailable', 'failed'],
  ])('never retries a TinyASR failure (%s) with another model', async (message, status) => {
    run.mockRejectedValueOnce(new Error(message));
    expect(await provider('auto').transcribeDetailed(audio, source)).toMatchObject({
      status,
      text: '',
      segments: [],
    });
    expect(binaries()).toEqual([tinyAsr.bin]);
  });

  it('skips silent PCM and does not retry steady noise after no-speech', async () => {
    decode.mockResolvedValueOnce(Buffer.alloc(pcm.length));
    const stt = provider('auto');
    expect((await stt.transcribeDetailed(audio, source)).status).toBe('no_speech');
    expect(run).not.toHaveBeenCalled();
    run.mockResolvedValueOnce(result('no_speech\n'));
    expect(await stt.transcribeDetailed(audio, source)).toMatchObject({
      status: 'no_speech',
      text: '',
      segments: [],
    });
    expect(binaries()).toEqual([tinyAsr.bin]);
  });

  function modulatedPcm() {
    const sound = Buffer.alloc(pcm.length);
    for (let i = 0; i < sound.length / 2; i++)
      sound.writeInt16LE(
        Math.round((Math.floor(i / 1600) % 2 ? 2100 : 510) * Math.sin(i * 0.089)),
        i * 2,
      );
    return sound;
  }

  it('rechecks modulated audio locally only in auto mode, preserving the original source', async () => {
    decode.mockResolvedValue(modulatedPcm());
    for (const mode of [provider('tinyasr', false), provider('auto', false)]) {
      run.mockResolvedValueOnce(result('no_speech\n'));
      expect((await mode.transcribeDetailed(audio, source)).status).toBe('no_speech');
    }
    run.mockResolvedValueOnce(result('no_speech\n'));
    const recovered = await provider('auto').transcribeDetailed(audio, source);
    expect(recovered).toMatchObject({
      engine: 'whisper',
      providerCalls: 2,
      attempts: 1,
      text: 'Bonjour ici',
    });
    expect(recovered.segments[0]).toMatchObject(source);
    expect(binaries()).toEqual([tinyAsr.bin, tinyAsr.bin, tinyAsr.bin, whisperBin]);
  });

  it('does not recheck when consent was revoked during TinyASR', async () => {
    decode.mockResolvedValue(modulatedPcm());
    let active = true;
    run.mockImplementationOnce(async () => {
      active = false;
      return result('no_speech\n');
    });
    expect(
      await provider('auto').transcribeDetailed(audio, { ...source, allowed: async () => active }),
    ).toMatchObject({ status: 'cancelled', text: '' });
    expect(binaries()).toEqual([tinyAsr.bin]);
  });

  it('checks consent again before starting a Whisper fallback', async () => {
    let allowed = true;
    run.mockImplementationOnce(async () => {
      allowed = false;
      return result(unsupported);
    });
    const response = await provider('auto').transcribeDetailed(audio, {
      ...source,
      allowed: async () => allowed,
    });
    expect(response).toMatchObject({
      status: 'cancelled',
      cause: 'revoked',
      text: '',
      segments: [],
    });
    expect(binaries()).toEqual([tinyAsr.bin]);
  });

  it('never sends a second request after cancellation during language detection', async () => {
    const stop = new AbortController();
    run.mockImplementationOnce(async () => {
      stop.abort();
      return result(unsupported);
    });
    const response = await provider('auto').transcribeDetailed(audio, {
      ...source,
      signal: stop.signal,
    });
    expect(response.status).toBe('cancelled');
    expect(binaries()).toEqual([tinyAsr.bin]);
  });

  it('keeps an explicitly remote request separate from both local engines', async () => {
    const remote = vi.fn(async (wav: Buffer) =>
      wav.subarray(0, 4).toString() === 'RIFF' ? 'Remote transcript' : '',
    );
    const response = await provider('auto').transcribeDetailed(audio, {
      source: 'current',
      remote,
    });
    expect(response).toMatchObject({
      provider: 'remote',
      status: 'ok',
      text: 'Remote transcript',
      providerCalls: 1,
    });
    expect(remote).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });

  it('retains the first engine and absolute timecodes when resuming with another language', async () => {
    const stop = new AbortController();
    let resume: SpeechCheckpoint | undefined;
    decode.mockResolvedValueOnce(Buffer.alloc(30_001 * 32, pcm));
    const partial = await provider('auto').transcribeDetailed(audio, {
      ...source,
      signal: stop.signal,
      checkpoint: async (state) => {
        resume = state;
        stop.abort();
      },
    });
    expect(partial.status).toBe('cancelled');
    expect(resume?.durationMs).toBe(30_000);
    run.mockResolvedValueOnce(result(unsupported));
    const response = await provider('auto').transcribeDetailed(audio, {
      ...source,
      resume,
      checkpoint: async () => {},
    });
    expect(response).toMatchObject({ status: 'ok', engine: 'mixed', durationMs: 30_500 });
    expect(response.segments[0]).toMatchObject({ ...source, startMs: 0 });
    expect(response.segments.at(-1)).toMatchObject({
      ...source,
      startMs: 30_100,
      endMs: 30_350,
      text: 'Bonjour ici',
    });
    expect(binaries()).toEqual([tinyAsr.bin, tinyAsr.bin, whisperBin]);
  });
});
