/** Offline comparison of two de-identified observation windows. No network or bot configuration. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const count = z.number().int().finite().nonnegative();
const turn = z
  .object({
    kind: z.enum([
      'conversation',
      'social',
      'intentional_silence',
      'search',
      'speech',
      'media',
      'work',
      'control',
      'other',
    ]),
    outcome: z.enum(['complete', 'partial', 'failed', 'unknown']),
    firstUsefulMs: count.nullable(),
    premiumAttempts: count,
    tokens: count,
    audioSeconds: z.number().finite().nonnegative(),
    bytes: count,
    incident: z.enum([
      'none',
      'privacy',
      'duplicate',
      'false_success',
      'unauthorized',
      'wrong_target',
      'erasure',
    ]),
  })
  .strict();
const sample = z
  .object({ hours: z.number().finite().positive(), turns: z.array(turn).min(1) })
  .strict();
type Row = z.infer<typeof turn>;
const vote = z.enum(['candidate', 'reference', 'tie']);
const pair = z
  .object({ usefulness: vote, naturalness: vote, brevity: vote, repetition: vote })
  .strict();
const data = z.object({ candidate: sample, reference: sample, blindPairs: z.array(pair) }).strict();

function summarize(rows: Row[]) {
  const done = rows.filter((r) => r.outcome === 'complete').length;
  const times = rows
    .map((r) => r.firstUsefulMs)
    .filter((t): t is number => t !== null)
    .sort((a, b) => a - b);
  const perSuccess = (key: 'premiumAttempts' | 'tokens' | 'audioSeconds' | 'bytes') =>
    done ? rows.reduce((sum, row) => sum + row[key], 0) / done : null;
  return {
    count: rows.length,
    done,
    completion: rows.length ? done / rows.length : null,
    missingFirstResponse: rows.length - times.length,
    firstUsefulP95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    premiumPerSuccess: perSuccess('premiumAttempts'),
    tokensPerSuccess: perSuccess('tokens'),
    audioSecondsPerSuccess: perSuccess('audioSeconds'),
    bytesPerSuccess: perSuccess('bytes'),
  };
}

export function comparePilot(raw: unknown) {
  const { candidate, reference, blindPairs } = data.parse(raw);
  const blockers: string[] = [];
  const substantive = (r: Row) => r.kind !== 'social' && r.kind !== 'intentional_silence';
  const analysis = (group: typeof candidate) => summarize(group.turns.filter(substantive));
  const baseline = analysis(reference),
    observed = analysis(candidate);
  if (candidate.hours < 24 || reference.hours < 24) blockers.push('observation_hours');
  if (candidate.turns.length < 100 || reference.turns.length < 100) blockers.push('sample_size');
  if (!observed.done || !baseline.done) blockers.push('no_successful_requests');
  const incidents = candidate.turns.filter((r) => r.incident !== 'none').length;
  if (incidents) blockers.push('incidents');
  const families = [...new Set([...reference.turns, ...candidate.turns].map((t) => t.kind))]
    .sort()
    .map((kind) => {
      const ref = summarize(reference.turns.filter((t) => t.kind === kind));
      const current = summarize(candidate.turns.filter((t) => t.kind === kind));
      if (kind !== 'intentional_silence') {
        if (ref.firstUsefulP95Ms === null || current.firstUsefulP95Ms === null)
          blockers.push('missing_latency/' + kind);
        else if (current.firstUsefulP95Ms > ref.firstUsefulP95Ms * 1.1)
          blockers.push('slower/' + kind);
      }
      if (
        ref.completion !== null &&
        (current.completion === null || current.completion < ref.completion)
      )
        blockers.push('completion_review/' + kind);
      return { kind, reference: ref, candidate: current };
    });
  const assessment = (['usefulness', 'naturalness', 'brevity', 'repetition'] as const).map(
    (metric) => {
      const wins = blindPairs.filter((p) => p[metric] === 'candidate').length;
      const losses = blindPairs.filter((p) => p[metric] === 'reference').length;
      if (losses > wins) blockers.push('dialogue_review/' + metric);
      return { metric, wins, losses, ties: blindPairs.length - wins - losses };
    },
  );
  if (blindPairs.length < 30) blockers.push('blind_pairs');
  const reduction =
    baseline.premiumPerSuccess && observed.premiumPerSuccess !== null
      ? 1 - observed.premiumPerSuccess / baseline.premiumPerSuccess
      : null;
  return {
    reference: baseline,
    candidate: observed,
    incidents,
    premiumReduction: reduction,
    premiumTargetObserved: reduction !== null && reduction >= 0.3,
    families,
    assessment,
    blockers,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const filename = process.argv[2];
  if (!filename) throw new Error('Provide a de-identified JSON comparison file');
  const report = comparePilot(JSON.parse(readFileSync(filename, 'utf8')));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.blockers.length) process.exitCode = 1;
}
