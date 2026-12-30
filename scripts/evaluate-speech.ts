import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { z } from 'zod';
import { SttProvider } from '../src/providers/voice/stt.js';

const root = process.argv[2];
if (!root) throw new Error('Provide a directory of authorized clips with manifest.json');
const rows = z
  .array(
    z.object({
      file: z.string().regex(/^[\w-]+\.(ogg|wav|mp3)$/),
      language: z.string(),
      text: z.string(),
      split: z.enum(['dev', 'holdout']),
      name: z.string().default(''),
      hour: z.string().default(''),
    }),
  )
  .min(1)
  .parse(JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')));
const language = z
  .string()
  .regex(/^(?:auto|[a-z]{2,3})$/)
  .parse(process.argv[4] ?? 'auto');
const cfg = {
  enabled: true,
  transcribeAll: false,
  timeoutMs: 90000,
  language,
  threads: 2,
  ffmpegBin: '/usr/bin/ffmpeg',
  whisperBin: resolve('vendor/whisper.cpp/build/bin/whisper-cli'),
  whisperModel: resolve(process.argv[3] ?? 'vendor/models/ggml-base.bin'),
};
const tokens = (line: string): string[] => line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
function distance(a: string[], b: string[]) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, x] of a.entries()) {
    const curr = [i + 1];
    for (const [j, y] of b.entries())
      curr.push(Math.min(prev[j + 1]! + 1, curr[j]! + 1, prev[j]! + Number(x !== y)));
    prev = curr;
  }
  return prev[b.length]!;
}
let next = 0;
const evaluate = async (row: (typeof rows)[number], model: SttProvider) => {
  const t = Date.now();
  const result = await model.transcribeDetailed(await readFile(join(root, row.file)), {
    source: 'current',
  });
  const expected = tokens(row.text);
  const observed = tokens(result.text);
  return {
    split: row.split,
    status: result.status,
    elapsedMs: Date.now() - t,
    durationMs: result.durationMs ?? 0,
    silence: row.language === 'silence',
    errors: distance(expected, observed),
    words: expected.length,
    name: row.name ? observed.includes(row.name.toLowerCase()) : null,
    hour: row.hour ? observed.includes(row.hour) : null,
    languageCorrect: row.language === result.language,
  };
};
const results: Awaited<ReturnType<typeof evaluate>>[] = [];
await Promise.all(
  [0, 1].map(async () => {
    const model = new SttProvider(cfg);
    while (next < rows.length) {
      const row = rows[next++]!;
      results.push(await evaluate(row, model));
      if (results.length % 10 === 0) process.stderr.write(String(results.length) + ' clips\n');
    }
  }),
);
for (const split of ['dev', 'holdout']) {
  const batch = results.filter((item) => item.split === split);
  if (!batch.length) continue;
  const speech = batch.filter((item) => !item.silence);
  const total = (key: 'elapsedMs' | 'durationMs' | 'errors' | 'words') =>
    speech.reduce((n, row) => n + row[key], 0);
  const hits = (key: 'name' | 'hour') => [
    speech.filter((r) => r[key]).length,
    speech.filter((r) => r[key] !== null).length,
  ];
  const sorted = speech.map((item) => item.elapsedMs).sort((a, b) => a - b);
  process.stdout.write(
    JSON.stringify({
      split,
      language,
      clips: batch.length,
      spoken: speech.length,
      ok: speech.filter((r) => r.status === 'ok').length,
      uncertain: speech.filter((r) => r.status === 'uncertain').length,
      nonSpeechCorrect: batch.filter((r) => r.silence && r.status === 'no_speech').length,
      silenceAccepted: batch.filter((r) => r.silence && r.status === 'ok').length,
      languageCorrect: speech.filter((r) => r.languageCorrect).length,
      failures: batch.filter((r) =>
        ['timeout', 'failed', 'unsupported', 'cancelled'].includes(r.status),
      ).length,
      p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
      realTimeFactor: total('elapsedMs') / total('durationMs'),
      lexicalWer: total('errors') / total('words'),
      nameHits: hits('name'),
      hourLiteralHits: hits('hour'),
    }) + '\n',
  );
}
