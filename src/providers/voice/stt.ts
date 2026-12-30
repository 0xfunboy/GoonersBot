import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { createAbortScope } from '../../utils/abort.js';
import type { SpeechResult, SpeechSegment } from '../../domain/types.js';
import {
  appendSpeechWindow,
  emptySpeech,
  isSpeechLanguage,
  type SpeechLanguage,
  type SpeechSource,
} from './transcript.js';
import { runProcessChecked } from '../../utils/process.js';
import type { VoiceConfig } from '../../config/index.js';
import { runTinyAsr } from './tinyasr.js';
import { speechPcmWindow } from './ffmpeg.js';
import { childLogger } from '../../utils/logger.js';

const log = childLogger('stt');

const WHISPER_CODE: Record<string, string> = {
  italian: 'it',
  english: 'en',
  russian: 'ru',
  spanish: 'es',
  portuguese: 'pt',
  ukrainian: 'uk',
};

/** Map a chat language NAME to a whisper code; unknown/undefined → 'auto'. */
export function langNameToWhisper(name?: string): string {
  return name && Object.hasOwn(WHISPER_CODE, name) ? WHISPER_CODE[name]! : 'auto';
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

const WINDOW_MS = 90_000;
const JOB_WINDOW_MS = 30_000;
const OVERLAP_MS = 1_500;
const PCM_BYTES_PER_MS = 32;
const SESSION_PREFIX = `gb-stt-${process.getuid?.() ?? 'local'}-`;

const whisperJson = z.object({
  result: z.object({
    language: z
      .string()
      .regex(/^[a-z]{2,3}$/i)
      .optional(),
  }),
  transcription: z.array(
    z.object({
      text: z.string(),
      offsets: z.object({
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
      }),
      tokens: z.array(z.object({ text: z.string(), p: z.number() })).optional(),
    }),
  ),
});

/** Only local, explicitly queued jobs can be resumed. Contains no audio or decoded samples. */
export interface SpeechCheckpoint {
  durationMs: number;
  calls: number;
  segments: SpeechSegment[];
  languages: string[];
  probabilitySum: number;
  probabilityCount: number;
  engine?: SpeechResult['engine'];
  uncertainLanguage?: boolean;
}

export interface SpeechOptions extends SpeechSource {
  signal?: AbortSignal;
  /** One local request only. Omitted leaves the configured transcription language unchanged. */
  language?: SpeechLanguage;
  /** Remote delivery is a deliberate single-use choice. A local null never triggers it. */
  remote?: (wav: Buffer, signal: AbortSignal) => Promise<string>;
  allowed?: () => Promise<boolean>;
  onProgress?: (processedMs: number) => void;
  resume?: SpeechCheckpoint;
  checkpoint?: (state: SpeechCheckpoint) => Promise<void>;
}

/** Cheap silence gate on signed 16-bit mono samples, before any transcription provider. */
export function hasAudiblePcm(pcm: Buffer): boolean {
  const frameSamples = 320; // 20 ms at 16 kHz
  let voicedFrames = 0;
  for (let i = 0; i + frameSamples * 2 <= pcm.length; i += frameSamples * 2) {
    let squares = 0;
    let sum = 0;
    for (let k = 0; k < frameSamples; k++) {
      const value = pcm.readInt16LE(i + k * 2);
      squares += value * value;
      sum += value;
    }
    const variance = squares / frameSamples - (sum / frameSamples) ** 2;
    if (variance > 64 ** 2 && ++voicedFrames >= 3) return true;
  }
  return false;
}

/** Limit second opinions to sustained, modulated sound. Ignore clicks, steady tones and hiss.
 * This is a conservative retry gate, never a transcription decision. */
export function shouldRecheckSpeech(pcm: Buffer): boolean {
  const size = 320; // 20 ms of mono PCM
  let peak = 0;
  let active = 0;
  let voiced = 0;
  let moving = 0;
  let previous = 0;
  for (let offset = 0; offset + size * 2 <= pcm.length; offset += size * 2) {
    let squares = 0;
    let sum = 0;
    let crossings = 0;
    let prior = 0;
    for (let i = 0; i < size; i++) {
      const sample = pcm.readInt16LE(offset + i * 2);
      if (i && sample >= 0 !== prior >= 0) crossings++;
      prior = sample;
      squares += sample * sample;
      sum += sample;
    }
    const energy = squares / size - (sum / size) ** 2;
    peak = Math.max(peak, energy);
    if (energy > 160 ** 2) {
      active++;
      if (crossings >= 2 && crossings < size * 0.35) voiced++;
      if (previous > 0 && (energy > previous * 2 || previous > energy * 2)) moving++;
    }
    previous = energy;
  }
  return peak > 350 ** 2 && active >= 8 && voiced >= 5 && moving >= 2;
}

/** PCM is already normalized by FFmpeg. Write a real seekable WAV with exact lengths. */
function wavFromPcm(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function uncertainSpeech(
  text: string,
  durationMs: number,
  meanProbability?: number,
): boolean {
  return (
    durationMs < 1200 ||
    text.replace(/[^\p{L}\p{N}]+/gu, '').length <= 3 ||
    (meanProbability !== undefined && meanProbability < 0.55)
  );
}

/** Clean only stale, private sessions created by this uid, never arbitrary /tmp entries. */
async function sweepStaleSessions(): Promise<void> {
  const root = tmpdir();
  const names = await readdir(root);
  for (const name of names) {
    if (
      !name.startsWith(SESSION_PREFIX) ||
      !/^[a-z0-9]{6}$/i.test(name.slice(SESSION_PREFIX.length))
    )
      continue;
    const directory = join(root, name);
    const info = await lstat(directory).catch(() => undefined);
    if (
      !info?.isDirectory() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o077) !== 0 ||
      Date.now() - info.mtimeMs < 24 * 3600_000
    )
      continue;
    await rm(directory, { recursive: true, force: true });
  }
}

export class SttProvider {
  private swept = false;
  constructor(private readonly cfg: VoiceConfig['stt']) {}

  get enabled(): boolean {
    if (!this.cfg.enabled) return false;
    if (this.cfg.engine === 'tinyasr') return Boolean(this.cfg.tinyAsr);
    return (
      this.cfg.whisperAvailable !== false ||
      (this.cfg.engine === 'auto' && Boolean(this.cfg.tinyAsr))
    );
  }

  /** Compatibility facade for link enrichment and existing local smoke tools. */
  async transcribe(audio: Buffer, _language?: string): Promise<string | null> {
    const result = await this.transcribeDetailed(audio, { source: 'current' });
    return result.status === 'ok' ? result.text : null;
  }

  async transcribeDetailed(audio: Buffer, options: SpeechOptions): Promise<SpeechResult> {
    const { source, speakerTelegramId, messageId, remote } = options;
    if (options.language !== undefined && (remote || !isSpeechLanguage(options.language)))
      return emptySpeech(source, 'unsupported', 'usage');
    if (!remote && !this.enabled) return emptySpeech(source, 'unsupported', 'unavailable');
    if (!audio.length) return emptySpeech(source, 'unsupported', 'empty_file');
    if (options.signal?.aborted) return emptySpeech(source, 'cancelled');
    const configured = (options.language ?? this.cfg.language)?.trim().toLowerCase() || 'auto';
    // Whisper also accepts full names. Preserve those configurations if TinyASR needs a code.
    const languageCode = Object.hasOwn(WHISPER_CODE, configured)
      ? WHISPER_CODE[configured]!
      : configured;
    const tinyLanguage = /^(auto|[a-z]{2,3})$/.test(languageCode);
    const canRetry = this.cfg.engine === 'auto' && this.cfg.whisperAvailable;
    const tiny = this.cfg.engine === 'whisper' || remote ? undefined : this.cfg.tinyAsr;
    if (tiny && !tinyLanguage && !canRetry) return emptySpeech(source, 'unsupported', 'language');
    const queued = Boolean(options.checkpoint && !remote);
    const resume = queued ? options.resume : undefined;
    const windowMs = queued ? JOB_WINDOW_MS : WINDOW_MS;
    const deadline = createAbortScope(
      queued ? 45 * 60_000 : this.cfg.timeoutMs,
      options.signal,
      'speech',
    );
    const signal = deadline.signal;
    let directory: string | undefined;
    let durationMs = resume?.durationMs ?? 0;
    let attempts = 0;
    let calls = resume?.calls ?? 0;
    let engine = resume?.engine;
    let uncertainLanguage = resume?.uncertainLanguage ?? false;
    const recordEngine = (value: 'whisper' | 'tinyasr') => {
      engine = engine && engine !== value ? 'mixed' : value;
    };
    const provider = remote ? 'remote' : 'local';
    const result = (status: SpeechResult['status'], cause?: string): SpeechResult => ({
      ...emptySpeech(source, status, cause),
      attempts,
      durationMs,
      provider,
      providerCalls: calls,
      ...(engine ? { engine } : {}),
    });
    try {
      if (!this.swept) {
        this.swept = true;
        void sweepStaleSessions().catch(() => log.warn('speech temporary cleanup failed'));
      }
      if (options.allowed && !(await options.allowed())) return result('cancelled', 'revoked');
      signal.throwIfAborted();
      directory = await mkdtemp(join(tmpdir(), SESSION_PREFIX));
      const path = join(directory, 'audio.src');
      await writeFile(path, audio, { mode: 0o600, signal });
      const segments: SpeechSegment[] = resume?.segments.slice() ?? [];
      let probabilitySum = resume?.probabilitySum ?? 0;
      let probabilityCount = resume?.probabilityCount ?? 0;
      const languages = new Set<string>(resume?.languages);
      const provenance = { source, messageId, speakerTelegramId };
      attempts = 1;
      for (let startMs = Math.max(0, durationMs - OVERLAP_MS); ; startMs += windowMs - OVERLAP_MS) {
        const raw = await speechPcmWindow(
          this.cfg.ffmpegBin,
          path,
          startMs,
          windowMs,
          this.cfg.timeoutMs,
          signal,
          queued,
        );
        const pcm = raw.subarray(0, windowMs * PCM_BYTES_PER_MS);
        const windowEnd = startMs + Math.round(pcm.length / PCM_BYTES_PER_MS);
        if (hasAudiblePcm(pcm)) {
          if (options.allowed && !(await options.allowed())) return result('cancelled', 'revoked');
          signal.throwIfAborted();
          const parts: SpeechSegment[] = [];
          if (remote) {
            calls++;
            const text = (await remote(wavFromPcm(pcm), signal)).trim();
            if (text && !isWhisperNoise(text)) parts.push({ ...provenance, text });
          } else {
            let response: z.infer<typeof whisperJson> | undefined;
            if (tiny && tinyLanguage) {
              calls++;
              const local = await runTinyAsr(
                tiny,
                pcm,
                languageCode,
                this.cfg.threads,
                this.cfg.timeoutMs,
                signal,
                queued,
              );
              signal.throwIfAborted();
              // This is a language score, never a probability for individual words.
              const unsure =
                local.status === 'ok' && languageCode === 'auto' && local.confidence < 0.55;
              if (local.status === 'ok' && !(unsure && canRetry)) {
                recordEngine('tinyasr');
                uncertainLanguage ||= unsure;
                response = {
                  result: { language: local.language },
                  transcription: local.transcription,
                };
              } else if (local.status === 'no_speech' && (!canRetry || !shouldRecheckSpeech(pcm))) {
                response = { result: {}, transcription: [] };
              } else {
                if (!canRetry) return result('unsupported', 'language');
                if (options.allowed && !(await options.allowed()))
                  return result('cancelled', 'revoked');
                signal.throwIfAborted();
              }
            }
            if (!response) {
              calls++;
              response = await this.runWhisper(
                directory,
                wavFromPcm(pcm),
                signal,
                startMs,
                queued,
                options.language,
              );
              if (response.transcription.length) recordEngine('whisper');
            }
            const language = response.result.language;
            if (language) languages.add(language);
            for (const part of response.transcription) {
              const text = part.text.trim();
              if (!text || isWhisperNoise(text)) continue;
              const begin = startMs + part.offsets.from;
              const end = Math.min(windowEnd, startMs + part.offsets.to);
              parts.push({
                ...provenance,
                text,
                ...(end > begin ? { startMs: begin, endMs: end } : {}),
              });
              for (const token of part.tokens ?? []) {
                if (/\p{L}|\p{N}/u.test(token.text) && !token.text.startsWith('[_')) {
                  probabilitySum += token.p;
                  probabilityCount++;
                }
              }
            }
          }
          appendSpeechWindow(segments, parts, durationMs);
        }
        durationMs = Math.max(durationMs, windowEnd);
        options.onProgress?.(durationMs);
        if (raw.length <= pcm.length) break;
        if (queued && options.checkpoint) {
          signal.throwIfAborted();
          if (options.allowed && !(await options.allowed())) return result('cancelled', 'revoked');
          await options.checkpoint({
            durationMs,
            calls,
            languages: [...languages],
            segments: segments.slice(),
            probabilitySum,
            probabilityCount,
            engine,
            uncertainLanguage,
          });
        }
      }
      signal.throwIfAborted();
      if (options.allowed && !(await options.allowed())) return result('cancelled', 'revoked');
      signal.throwIfAborted();
      const text = segments
        .map((segment) => segment.text)
        .join('\n')
        .trim();
      if (!text || isWhisperNoise(text) || !/[\p{L}\p{N}]/u.test(text)) return result('no_speech');
      const probability = probabilityCount ? probabilitySum / probabilityCount : undefined;
      const uncertain = uncertainLanguage || uncertainSpeech(text, durationMs, probability);
      return {
        ...result(uncertain ? 'uncertain' : 'ok'),
        text,
        segments,
        language: [...languages].join(', ') || undefined,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (options.signal?.aborted) return result('cancelled');
      if (deadline.timedOut() || /timed out|timeout/i.test(reason)) return result('timeout');
      if (/does not contain any stream|matches no streams/i.test(reason))
        return result('no_speech');
      if (/invalid data found|could not find codec parameters/i.test(reason))
        return result('unsupported', 'format');
      log.warn({ provider, calls }, 'speech transcription failed');
      return result('failed');
    } finally {
      deadline.dispose();
      if (directory)
        await rm(directory, { recursive: true, force: true }).catch(() =>
          log.warn('temporary speech cleanup failed'),
        );
    }
  }

  private async runWhisper(
    directory: string,
    wav: Buffer,
    signal: AbortSignal,
    startMs: number,
    queued: boolean,
    language?: SpeechLanguage,
  ) {
    const stem = join(directory, String(startMs));
    const input = stem + '.wav';
    await writeFile(input, wav, { signal, mode: 0o600 });
    const libDirs = whisperSharedLibDirs(this.cfg.whisperBin);
    const ldLibraryPath = [...libDirs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    await runProcessChecked(
      this.cfg.whisperBin,
      [
        '-m',
        this.cfg.whisperModel,
        '-f',
        input,
        '-l',
        language ?? (this.cfg.language || 'auto'),
        '-t',
        String(this.cfg.threads),
        '-np',
        '-ojf',
        '-of',
        stem,
      ],
      {
        timeoutMs: this.cfg.timeoutMs,
        signal,
        priority: queued ? 'background' : 'interactive',
        maxFileBytes: 8 * 1024 * 1024,
        ...(ldLibraryPath ? { env: { ...process.env, LD_LIBRARY_PATH: ldLibraryPath } } : {}),
      },
      'whisper',
    );
    const json = await readFile(stem + '.json', { encoding: 'utf8', signal });
    await rm(input);
    await rm(stem + '.json');
    return whisperJson.parse(JSON.parse(json));
  }
}

export function whisperSharedLibDirs(whisperBin: string): string[] {
  const buildDir = dirname(dirname(whisperBin));
  return [join(buildDir, 'src'), join(buildDir, 'ggml', 'src')].filter((dir) => existsSync(dir));
}
