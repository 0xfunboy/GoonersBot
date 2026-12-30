import { runProcessChecked } from '../../utils/process.js';
import type { VoiceConfig } from '../../config/index.js';

const PCM = ['-ar', '24000', '-ac', '1', '-f', 's16le'];
const COMMON = [
  '-nostdin',
  '-hide_banner',
  '-loglevel',
  'error',
  '-xerror',
  '-protocol_whitelist',
  'pipe',
];
const MAX_PCM_BYTES = 64 * 1024 * 1024;

/** Each provider response has its own container. Never concatenate WAV/Opus files bytewise. */
export class VoiceAssembly {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly config: VoiceConfig['tts']) {}

  async append(audio: Buffer, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const { stdout } = await runProcessChecked(
      this.config.ffmpegBin,
      [...COMMON, '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', ...PCM, 'pipe:1'],
      {
        timeoutMs: this.config.timeoutMs,
        signal,
        input: audio,
        collectStdout: true,
        maxStdoutBytes: MAX_PCM_BYTES - this.size,
      },
      'tts-decode',
    );
    if (!stdout.length || stdout.length % 2 || !stdout.some((byte) => byte !== 0))
      throw new Error('Empty TTS segment');
    this.size += stdout.length;
    this.chunks.push(stdout);
  }

  async finish(signal: AbortSignal): Promise<Buffer> {
    signal.throwIfAborted();
    const tail = Math.max(0, this.config.tailPaddingMs);
    const input = Buffer.concat(this.chunks, this.size);
    this.chunks.length = 0;
    const { stdout } = await runProcessChecked(
      this.config.ffmpegBin,
      [
        ...COMMON,
        ...PCM,
        '-i',
        'pipe:0',
        ...(tail ? ['-af', 'apad=pad_dur=' + String(tail / 1000)] : []),
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        '-ar',
        '48000',
        '-ac',
        '1',
        '-f',
        'ogg',
        'pipe:1',
      ],
      {
        timeoutMs: this.config.timeoutMs,
        signal,
        input,
        collectStdout: true,
        maxStdoutBytes: 16 * 1024 * 1024,
      },
      'tts-encode',
    );
    if (stdout.toString('ascii', 0, 4) !== 'OggS' || !stdout.includes('OpusHead'))
      throw new Error('Invalid final voice note');
    return stdout;
  }
}
