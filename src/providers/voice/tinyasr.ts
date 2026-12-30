import type { TinyAsrInstallation } from '../../config/tinyasr.js';
import { runProcessChecked } from '../../utils/process.js';

interface Phrase {
  text: string;
  offsets: { from: number; to: number };
}

type TinyResult =
  | { status: 'no_speech' | 'unsupported' }
  | { status: 'ok'; language: string; confidence: number; transcription: Phrase[] };

function malformed(): never {
  // A protocol error must never include transcript data.
  throw new Error('Invalid TinyASR response');
}

/** UTF-8 header followed by word timings, spacing flag and text. */
export function parseTinyAsr(output: Buffer): TinyResult {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(output);
  if (!raw.endsWith('\n')) return malformed();
  const [header, ...lines] = raw.slice(0, -1).split('\n');
  if (header === 'no_speech' && !lines.length) return { status: 'no_speech' };
  const [kind, language, score, ...extra] = (header ?? '').split('\t');
  if (!language || !/^(?:[a-z]{2,3}(?:-[a-zA-Z]{2,10})?|other)$/.test(language)) return malformed();
  if (kind === 'unsupported' && score === undefined && !lines.length)
    return { status: 'unsupported' };
  if (kind !== 'ok' || extra.length || !score || !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(score))
    return malformed();

  const transcription: Phrase[] = [];
  for (const line of lines) {
    const row = /^(\d{1,5})\t(\d{1,5})\t([01])\t([^\t\r\n]+)$/u.exec(line);
    if (!row) return malformed();
    const from = Number(row[1]);
    const to = Number(row[2]);
    const join = row[3] === '1';
    const text = row[4]!.trim();
    const last = transcription.at(-1);
    if (!text || to < from || to > 90_040 || (last && last.offsets.from > from)) return malformed();
    // Bound a cue by a pause, a sentence boundary, or its reading time.
    if (
      !last ||
      from - last.offsets.to >= 700 ||
      (!join &&
        (/[.!?。？！]$/u.test(last.text) ||
          to - last.offsets.from > 6000 ||
          last.text.length >= 72))
    ) {
      transcription.push({ text, offsets: { from, to } });
    } else {
      last.text += (join ? '' : ' ') + text;
      last.offsets.to = Math.max(last.offsets.to, to);
    }
  }
  if (!transcription.length) return { status: 'no_speech' };
  return { status: 'ok', language, confidence: Number(score), transcription };
}

export async function runTinyAsr(
  installation: TinyAsrInstallation,
  pcm: Buffer,
  language: string,
  threads: number,
  timeoutMs: number,
  signal: AbortSignal,
  queued: boolean,
): Promise<TinyResult> {
  const { stdout } = await runProcessChecked(
    installation.bin,
    [installation.directory, language, String(Math.max(1, Math.min(threads, 8)))],
    {
      input: pcm,
      collectStdout: true,
      maxStdoutBytes: 512 * 1024,
      maxOutputBytes: 544 * 1024,
      maxStderrBytes: 4096,
      timeoutMs,
      signal,
      priority: queued ? 'background' : 'interactive',
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    },
    'tinyasr',
  );
  return parseTinyAsr(stdout);
}
