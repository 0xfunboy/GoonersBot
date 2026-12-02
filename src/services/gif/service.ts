import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMProvider } from '../../providers/llm/types.js';
import { runProcess } from '../../utils/process.js';
import { childLogger } from '../../utils/logger.js';
import type { ConvertVideoOptions, GifSearchResult } from './types.js';
import { FALLBACK_MEME_GIFS, getRandomFallbackMeme } from './fallbackMemes.js';

const log = childLogger('gif-service');

export class GifService {
  /**
   * Search animated GIFs using DuckDuckGo's direct image engine (type:gif).
   * Fully anonymous, zero API keys, high latency resilience.
   */
  async searchGifs(query: string, signal?: AbortSignal): Promise<GifSearchResult[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return FALLBACK_MEME_GIFS;

    try {
      const ddgUrl = `https://duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}`;
      const res1 = await fetch(ddgUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal,
      });

      const html = await res1.text();
      const vqdMatch = html.match(/vqd=["']?([0-9-]+)/i) || html.match(/vqd=([0-9-]+)/i);
      if (!vqdMatch) {
        log.debug({ query: cleanQuery }, 'no vqd found on ddg search page');
        return this.searchFallbackMemes(cleanQuery);
      }

      const vqd = vqdMatch[1]!;
      const apiEndpoint = `https://duckduckgo.com/i.js?l=it-it&o=json&q=${encodeURIComponent(
        cleanQuery,
      )}&vqd=${vqd}&f=,,,type:gif`;

      const res2 = await fetch(apiEndpoint, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Referer: 'https://duckduckgo.com/',
          Accept: 'application/json',
        },
        signal,
      });

      if (!res2.ok) {
        log.debug({ status: res2.status }, 'ddg gif search returned non-200');
        return this.searchFallbackMemes(cleanQuery);
      }

      const data = (await res2.json()) as {
        results?: Array<{ image?: string; title?: string; width?: number; height?: number }>;
      };
      const rawResults = data.results ?? [];

      const filtered = rawResults
        .filter((r) =>
          Boolean(
            r.image &&
            (r.image.includes('.gif') || r.image.includes('tenor') || r.image.includes('giphy')),
          ),
        )
        .map((r) => ({
          url: r.image!,
          title: r.title ? r.title.replace(/<[^>]+>/g, '').trim() : cleanQuery,
          width: r.width,
          height: r.height,
        }));

      if (filtered.length > 0) {
        return filtered;
      }
    } catch (err) {
      log.debug({ err, query: cleanQuery }, 'ddg gif search query failed');
    }

    return this.searchFallbackMemes(cleanQuery);
  }

  /**
   * Downloads the remote GIF/media into a memory buffer with size and timeout guards.
   */
  async fetchGifBuffer(
    url: string,
    timeoutMs = 8_000,
    signal?: AbortSignal,
  ): Promise<Buffer | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const combinedSignal = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;

      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'image/gif,image/webp,image/*,*/*;q=0.8',
        },
        signal: combinedSignal,
      });
      clearTimeout(timeout);

      if (!res.ok) return null;

      const arrayBuf = await res.arrayBuffer();
      // 15MB ceiling for Telegram GIF uploads
      if (arrayBuf.byteLength > 15 * 1024 * 1024 || arrayBuf.byteLength === 0) {
        return null;
      }

      return Buffer.from(arrayBuf);
    } catch (err) {
      log.debug({ err, url }, 'failed to download gif buffer');
      return null;
    }
  }

  /**
   * Turns any input photo / avatar / image into a 360-degree spinning, looping GIF animation.
   * Directly satisfies the community's "gif rotanti" meme request!
   */
  async createSpinningGif(
    imageBuffer: Buffer,
    ffmpegBin = 'ffmpeg',
    signal?: AbortSignal,
  ): Promise<Buffer> {
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'goon-spin-'));
      const inPath = join(dir, 'input.png');
      const outPath = join(dir, 'spin.mp4');

      await writeFile(inPath, imageBuffer);

      // Rotate 360 deg over 2.5 seconds at 20fps, scaled and padded to 320x320
      const args = [
        '-loop',
        '1',
        '-i',
        inPath,
        '-t',
        '2.5',
        '-r',
        '20',
        '-filter_complex',
        '[0:v]scale=320:320:force_original_aspect_ratio=decrease,pad=320:320:(ow-iw)/2:(oh-ih)/2:color=black@0,rotate=2*PI*t/2.5:c=none:ow=320:oh=320[out]',
        '-map',
        '[out]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-y',
        outPath,
      ];

      const res = await runProcess(ffmpegBin, args, {
        timeoutMs: 15_000,
        signal,
      });

      if (res.code !== 0) {
        throw new Error(`ffmpeg spinning filter failed with exit code ${res.code}: ${res.stderr}`);
      }

      return await readFile(outPath);
    } finally {
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * Converts any replied video / round video-note / clip into an optimized, looping
   * Telegram animation MP4 (no audio track, native GIF presentation).
   */
  async convertVideoToGif(
    videoBuffer: Buffer,
    ffmpegBin = 'ffmpeg',
    opts: ConvertVideoOptions = {},
  ): Promise<Buffer> {
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'goon-conv-'));
      const inPath = join(dir, 'input.mp4');
      const outPath = join(dir, 'anim.mp4');

      await writeFile(inPath, videoBuffer);

      const maxDuration = Math.min(20, Math.max(1, opts.maxDurationSeconds ?? 12));
      let vf = 'fps=18,scale=min(480\\,iw):-2';

      if (opts.reverse) {
        vf += ',reverse';
      }

      if (opts.speed && opts.speed > 0 && opts.speed !== 1) {
        const factor = (1 / opts.speed).toFixed(2);
        vf = `setpts=${factor}*PTS,` + vf;
      }

      const args = [
        '-i',
        inPath,
        '-t',
        String(maxDuration),
        '-an',
        '-vf',
        vf,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-y',
        outPath,
      ];

      const res = await runProcess(ffmpegBin, args, {
        timeoutMs: 25_000,
        signal: opts.signal,
      });

      if (res.code !== 0) {
        throw new Error(`ffmpeg video conversion failed with exit code ${res.code}: ${res.stderr}`);
      }

      return await readFile(outPath);
    } finally {
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * Intelligently infers a reaction GIF search query from text being replied to using Cortex LLM.
   */
  async inferReactionQuery(
    repliedText: string,
    llm?: LLMProvider,
    signal?: AbortSignal,
  ): Promise<string> {
    if (llm && llm.capabilities.chat && repliedText.trim()) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1_500);
        const combinedSignal = signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal;

        const res = await llm.chatCompletion({
          system:
            'Sei un assistente specializzato in meme e reazioni visive. Data una frase di una chat, restituisci ESCLUSIVAMENTE 1 o 2 parole chiave (in inglese o italiano) per cercare la reazione GIF perfetta. Non aggiungere commenti o punteggiatura.',
          messages: [
            {
              role: 'user',
              content: `Frase: "${repliedText.slice(0, 200)}"\nParole chiave per la GIF:`,
            },
          ],
          temperature: 0.7,
          maxTokens: 20,
          signal: combinedSignal,
        });
        clearTimeout(timeout);

        const candidate = res.text?.replace(/["'.!?]/g, '').trim();
        if (candidate && candidate.length >= 2 && candidate.length <= 40) {
          return candidate;
        }
      } catch {
        // Fallback below
      }
    }

    const defaultReactions = [
      'facepalm',
      'mind blown',
      'laughing crying',
      'shocked cat',
      'applause cheers',
      'popcorn drama',
      'disaster smile',
      'confused travolta',
      'dancing pedro',
      'theoden lord of the rings',
    ];
    return defaultReactions[Math.floor(Math.random() * defaultReactions.length)]!;
  }

  private searchFallbackMemes(query: string): GifSearchResult[] {
    const q = query.toLowerCase();
    const matched = FALLBACK_MEME_GIFS.filter(
      (m) => m.title.toLowerCase().includes(q) || q.includes(m.title.toLowerCase()),
    );
    if (matched.length > 0) return matched;
    return [getRandomFallbackMeme()];
  }
}

export const gifService = new GifService();
