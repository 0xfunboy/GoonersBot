import { describe, expect, it } from 'vitest';
import { comparePilot } from '../scripts/evaluate-pilot.js';

const row = {
  kind: 'work',
  outcome: 'complete',
  firstUsefulMs: 100,
  premiumAttempts: 1,
  tokens: 3,
  audioSeconds: 0,
  bytes: 0,
  incident: 'none',
};
const trial = (turns: (typeof row)[], hours = 24) => ({ hours, turns });
const blindPairs = Array.from({ length: 30 }, () => ({
  usefulness: 'tie',
  naturalness: 'tie',
  brevity: 'tie',
  repetition: 'tie',
}));
const sample = Array.from({ length: 100 }, () => row);
const reference = trial(sample.map((r) => ({ ...r, premiumAttempts: 2 })));

describe('de-identified pilot comparison', () => {
  it('counts attempts on unsuccessful turns and separates social responses', () => {
    const report = comparePilot({
      reference,
      candidate: trial([
        ...sample,
        { ...row, kind: 'social', premiumAttempts: 999 },
        { ...row, outcome: 'failed', premiumAttempts: 10 },
      ]),
      blindPairs,
    });
    expect(report.candidate.premiumPerSuccess).toBe(1.1);
    expect(report.premiumReduction).toBeCloseTo(0.45);
    expect(report.blockers).toContain('completion_review/work');
  });
  it('requires sufficient observation, blind reviews and zero incidents', () => {
    const report = comparePilot({
      reference,
      candidate: trial([{ ...row, incident: 'duplicate', firstUsefulMs: 111 }], 2),
      blindPairs: [],
    });
    expect(report.blockers).toEqual(
      expect.arrayContaining([
        'observation_hours',
        'sample_size',
        'incidents',
        'slower/work',
        'blind_pairs',
      ]),
    );
    expect(comparePilot({ reference, candidate: trial(sample), blindPairs }).blockers).toEqual([]);
  });
  it('rejects text and user IDs in observation rows', () => {
    for (const field of [{ message: 'secret' }, { telegramId: 42 }])
      expect(() =>
        comparePilot({ reference, candidate: trial([{ ...row, ...field }]), blindPairs }),
      ).toThrow();
  });
});
