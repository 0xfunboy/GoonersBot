import type { VoiceConfig } from '../../config/index.js';
import { childLogger } from '../../utils/logger.js';
import { createAbortScope } from '../../utils/abort.js';
import { readBoundedResponseBuffer } from '../../utils/safeRemoteFetch.js';
import { speakableText, speechChunks } from './speechText.js';
import { VoiceAssembly } from './voiceAssembly.js';

const log = childLogger('tts');

const VOICE_BY_LANGUAGE: Record<string, string> = {
  italian: 'im_nicola',
  english: 'am_michael',
  spanish: 'em_alex',
};

/** OpenAI-compatible speech endpoint. One complete Telegram note per request. */
export class TtsProvider {
  constructor(private readonly cfg: VoiceConfig['tts']) {}

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  private voiceFor(language?: string): string {
    return (language && VOICE_BY_LANGUAGE[language]) || this.cfg.voice;
  }

  private async request(input: string, voice: string, signal: AbortSignal): Promise<Buffer> {
    const scope = createAbortScope(this.cfg.timeoutMs, signal, 'TTS segment');
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.cfg.apiKey) headers.Authorization = 'Bearer ' + this.cfg.apiKey;
      // WAV avoids truncated provider Opus and permits a single encode after joining.
      const format =
        this.cfg.format === 'opus' && this.cfg.ffmpegAvailable ? 'wav' : this.cfg.format;
      const response = await fetch(this.cfg.baseUrl + '/v1/audio/speech', {
        method: 'POST',
        headers,
        signal: scope.signal,
        body: JSON.stringify({
          model: this.cfg.model,
          input,
          voice,
          response_format: format,
          speed: this.cfg.speed,
        }),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('TTS request failed');
      }
      const audio = await readBoundedResponseBuffer(response, 24 * 1024 * 1024, scope.signal);
      if (audio.length < 64) throw new Error('Empty TTS response');
      return audio;
    } finally {
      scope.dispose();
    }
  }

  /** Never return a prefix if a later request, conversion or cancellation fails. */
  async synth(text: string, language?: string, signal?: AbortSignal): Promise<Buffer | null> {
    if (!this.cfg.enabled || !this.cfg.baseUrl || signal?.aborted) return null;
    const clean = speakableText(text);
    if (!clean) return null;
    const voice = this.voiceFor(language);
    const started = Date.now();
    const scope = createAbortScope(Math.max(this.cfg.timeoutMs, 220_000), signal, 'TTS synthesis');
    let completed = 0;
    try {
      const chunks = speechChunks(clean, this.cfg.maxChars);
      if (!this.cfg.ffmpegAvailable && (chunks.length !== 1 || this.cfg.format !== 'opus')) {
        log.warn({ parts: chunks.length }, 'FFmpeg required to assemble voice note');
        return null;
      }
      const assembly = new VoiceAssembly(this.cfg);
      for (const input of chunks) {
        scope.signal.throwIfAborted();
        const audio = await this.request(input, voice, scope.signal);
        scope.signal.throwIfAborted();
        if (!this.cfg.ffmpegAvailable) {
          return audio.length >= 1024 &&
            audio.toString('ascii', 0, 4) === 'OggS' &&
            audio.includes('OpusHead')
            ? audio
            : null;
        }
        await assembly.append(audio, scope.signal);
        completed++;
      }
      const ogg = await assembly.finish(scope.signal);
      scope.signal.throwIfAborted();
      log.info(
        {
          characters: clean.length,
          parts: completed,
          bytes: ogg.length,
          elapsedMs: Date.now() - started,
        },
        'voice synthesis complete',
      );
      return ogg;
    } catch {
      log.warn(
        { completed, cancelled: scope.signal.aborted, elapsedMs: Date.now() - started },
        'voice synthesis failed',
      );
      return null;
    } finally {
      scope.dispose();
    }
  }
}
