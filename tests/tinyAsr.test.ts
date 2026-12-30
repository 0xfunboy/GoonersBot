import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv, resolveVoiceConfig } from '../src/config/index.js';
import { findTinyAsr } from '../src/config/tinyasr.js';
import { parseTinyAsr } from '../src/providers/voice/tinyasr.js';
import { parseSpeechArgs } from '../src/telegram/speech.js';

describe('TinyASR installation and selection', () => {
  let directory: string | undefined;
  afterEach(() => {
    if (directory) rmSync(directory, { force: true, recursive: true });
    directory = undefined;
  });
  function fixture() {
    const dir = (directory = mkdtempSync(join(tmpdir(), 'tinyasr-config-')));
    const bin = join(dir, 'tinyasr-cli');
    for (const name of ['en-es-it-pt.tzf', 'tinylid.bin', 'silero_vad.onnx', 'tinyasr-cli']) {
      writeFileSync(join(dir, name), 'test', { mode: 0o700 });
    }
    const version = 'a'.repeat(64);
    writeFileSync(join(dir, 'VERSION'), version + '\n');
    const config = (extra: Record<string, string> = {}) =>
      resolveVoiceConfig(
        loadEnv({
          TELEGRAM_BOT_TOKEN: 'test',
          STT_ENABLED: 'true',
          TINYASR_DIR: dir,
          WHISPER_BIN: join(dir, 'missing'),
          WHISPER_MODEL: join(dir, 'missing.bin'),
          FFMPEG_BIN: process.execPath,
          ...extra,
        }),
      ).stt;
    return { dir, bin, version, config };
  }
  it('can use an installed TinyASR alone and respects opt-out, explicit engine and decoder', () => {
    const { dir, bin, version, config } = fixture();
    expect(config()).toMatchObject({
      enabled: true,
      engine: 'auto',
      tinyAsr: { directory: dir, bin, version },
      whisperAvailable: false,
    });
    expect(config({ STT_ENGINE: 'tinyasr' }).enabled).toBe(true);
    expect(config({ STT_ENGINE: 'whisper' }).enabled).toBe(false);
    expect(config({ STT_ENABLED: 'false' }).enabled).toBe(false);
    expect(config({ FFMPEG_BIN: join(dir, 'missing') }).enabled).toBe(false);
    expect(() => config({ STT_ENGINE: 'cloud' })).toThrow();
  });
  it('keeps auto compatible with Whisper and never substitutes Whisper in strict mode', () => {
    const { dir, config } = fixture();
    const available = { WHISPER_BIN: process.execPath, WHISPER_MODEL: process.execPath };
    rmSync(join(dir, 'silero_vad.onnx'));
    expect(config(available)).toMatchObject({
      enabled: true,
      tinyAsr: undefined,
      whisperAvailable: true,
    });
    expect(config({ ...available, STT_ENGINE: 'tinyasr' }).enabled).toBe(false);
    expect(config().enabled).toBe(false);
  });
  it('ignores a non-executable CLI, an incomplete model or a broken installation stamp', () => {
    const { dir, bin } = fixture();
    chmodSync(bin, 0o600);
    expect(findTinyAsr(dir)).toBeUndefined();
    chmodSync(bin, 0o700);
    writeFileSync(join(dir, 'en-es-it-pt.tzf'), '');
    expect(findTinyAsr(dir)).toBeUndefined();
    writeFileSync(join(dir, 'en-es-it-pt.tzf'), 'test');
    writeFileSync(join(dir, 'VERSION'), 'broken');
    expect(findTinyAsr(dir)).toBeUndefined();
  });
  it.each(['pt', 'ru', 'uk'])(
    'accepts the local %s override without opening the remote path',
    (language) => {
      expect(parseSpeechArgs([language, 'srt'])).toEqual({ language, format: 'srt' });
      expect(parseSpeechArgs([language, 'remote'])).toBeNull();
    },
  );
});

describe('TinyASR timing protocol', () => {
  const parse = (text: string) => parseTinyAsr(Buffer.from(text));
  it('preserves natural spaces and Unicode punctuation, breaking cues on sentence ends and pauses', () => {
    const response = parse(
      'ok\tit\t0.71\n30\t70\t0\tL’\n80\t180\t1\tora\n200\t450\t0\tesatta.\n520\t650\t0\tCiao\n1540\t1900\t0\tMarco\n',
    );
    expect(response).toEqual({
      status: 'ok',
      language: 'it',
      confidence: 0.71,
      transcription: [
        { text: 'L’ora esatta.', offsets: { from: 30, to: 450 } },
        { text: 'Ciao', offsets: { from: 520, to: 650 } },
        { text: 'Marco', offsets: { from: 1540, to: 1900 } },
      ],
    });
  });
  it('distinguishes empty output from a valid response without speech', () => {
    expect(parse('ok\tit\t1\n')).toEqual({ status: 'no_speech' });
    expect(parse('no_speech\n')).toEqual({ status: 'no_speech' });
    expect(parse('unsupported\tuz-Cyrl\n')).toEqual({ status: 'unsupported' });
    expect(() => parse('')).toThrow();
  });
  it.each([
    'ok\tit\tNaN\n',
    'ok\tit\t1.1\n',
    'ok\tit\t1\n0\t10\t2\tprivate\n',
    'ok\tit\t1\n500\t10\t0\tprivate\n',
    'ok\tit\t1\n0\t10\t0\tprivate',
    'ok\tit\t1\n0\t10\t0\tprivate\tfield\n',
    'unsupported\tfr\nprivate\n',
    'no_speech\nprivate\n',
  ])('rejects malformed or partial results without echoing content (case %#)', (line) => {
    expect(() => parse(line)).toThrow('Invalid TinyASR response');
  });
});
