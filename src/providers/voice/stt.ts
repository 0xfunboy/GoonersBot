import { existsSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { runProcessChecked } from '../../utils/process.js';
import type { VoiceConfig } from '../../config/index.js';
import { decodeFileToWhisperWav } from './ffmpeg.js';
import { childLogger } from '../../utils/logger.js';

const log = childLogger('stt');

const WHISPER_CODE: Record<string, string> = {
  italian: 'it',
  english: 'en',
  russian: 'ru',
  spanish: 'es',
};

/** Map a chat language NAME to a whisper code; unknown/undefined → 'auto'. */
export function langNameToWhisper(name?: string): string {
  return (name && WHISPER_CODE[name]) || 'auto';
}

// whisper hallucinates boilerplate on silence/music (sub credits, "thanks for watching", note glyphs).
// Treat these as "no speech" so a silent video does not inject a misleading fake transcript.
const WHISPER_NOISE_RE =
  /^(\[?(blank_?audio|silence|music|inaudible|no speech|musica|applausi|applause)\]?[.!]?|♪+.*|sottotitoli (e revisione )?(a cura di|creati).*|.*amara\.org.*|thanks for watching\.?|thank you\.?|please subscribe.*|sottotitoli.*comunit.*)$/i;

/** True when whisper output is a known silence/hallucination artifact rather than real speech. */
export function isWhisperNoise(text: string): boolean {
  const t = text.trim();
  if (WHISPER_NOISE_RE.test(t)) return true;
  // a single short repeated token (e.g. "you you you", ". . .") is also noise
  const words = t
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 3 && new Set(words).size === 1) return true;
  return false;
}

/**
 * STT provider: local whisper.cpp (whisper-cli). Converts incoming audio → 16 kHz WAV via ffmpeg,
 * runs whisper-cli, returns the transcript. Fully local, no network, modest CPU. Degrades to null.
 */
export class SttProvider {
  constructor(private readonly cfg: VoiceConfig['stt']) {}

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  /**
   * `language` is an OPTIONAL chat-language hint. It is intentionally NOT used to force whisper:
   * media can be in any language (e.g. an English video posted in an Italian chat), so we let whisper
   * auto-detect unless a fixed STT_LANGUAGE is configured.
   */
  async transcribe(audio: Buffer, language?: string): Promise<string | null> {
    if (!this.cfg.enabled) return null;
    void language;
    // Write the raw media to a seekable temp file first: voice notes (ogg) decode fine from a pipe,
    // but videos/audio files (mp4 with a trailing moov atom) need ffmpeg to seek. Decode from path.
    const stem = randomBytes(6).toString('hex');
    const src = join(tmpdir(), `gb-stt-${stem}.src`);
    const wavPath = join(tmpdir(), `gb-stt-${stem}.wav`);
    try {
      await writeFile(src, audio);
      const wav = await decodeFileToWhisperWav(this.cfg.ffmpegBin, src, this.cfg.timeoutMs);
      await writeFile(wavPath, wav);
      const text = await this.runWhisper(wavPath, this.resolveLang());
      const clean = text.trim();
      if (clean.length < 2 || isWhisperNoise(clean)) return null;
      return clean;
    } catch (err) {
      log.warn({ err }, 'stt transcription failed');
      return null;
    } finally {
      await unlink(src).catch(() => undefined);
      await unlink(wavPath).catch(() => undefined);
    }
  }

  /** A fixed STT_LANGUAGE wins; otherwise whisper auto-detects the spoken language. */
  private resolveLang(): string {
    if (this.cfg.language && this.cfg.language !== 'auto') return this.cfg.language;
    return 'auto';
  }

  private async runWhisper(wavPath: string, lang: string): Promise<string> {
    const args = [
      '-m',
      this.cfg.whisperModel,
      '-f',
      wavPath,
      '-l',
      lang,
      '-t',
      String(this.cfg.threads),
      '-np', // no progress prints
      '-nt', // no timestamps
    ];
    const libDirs = whisperSharedLibDirs(this.cfg.whisperBin);
    const ldLibraryPath = [...libDirs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    const r = await runProcessChecked(
      this.cfg.whisperBin,
      args,
      {
        timeoutMs: this.cfg.timeoutMs,
        collectStdout: true,
        ...(ldLibraryPath ? { env: { ...process.env, LD_LIBRARY_PATH: ldLibraryPath } } : {}),
      },
      'whisper',
    );
    return r.stdout.toString();
  }
}

export function whisperSharedLibDirs(whisperBin: string): string[] {
  const buildDir = dirname(dirname(whisperBin));
  return [join(buildDir, 'src'), join(buildDir, 'ggml', 'src')].filter((dir) => existsSync(dir));
}
