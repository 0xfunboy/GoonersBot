import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import baseline from './cortex-baseline.json' with { type: 'json' };

// Compare the offline controls to the observed fallback, separately from LLM decisions.
export function checkReports(product, cortex, report) {
  for (const [result, size] of [
    [product, 16],
    [cortex, 15],
  ]) {
    const { total, passed, failed } = result.summary;
    if (
      failed !== 0 ||
      total < size ||
      passed !== total ||
      result.checks.length !== total ||
      !result.checks.every((c) => c.ok === true)
    )
      throw Error('Product or Cortex regression');
  }
  if (report.mode !== 'offline-fallback' || report.violations !== 0 || report.total < 204)
    throw Error('Invalid offline evaluation');
  for (const [name, prior] of Object.entries(baseline)) {
    const current = report.families[name];
    if (
      !current ||
      current.total < prior.total ||
      current.unambiguous < prior.unambiguous ||
      current.correct < prior.correct ||
      current.violations !== 0 ||
      current.correct * prior.unambiguous < prior.correct * current.unambiguous
    )
      throw Error('Offline Cortex regression in ' + name);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (name) => JSON.parse(readFileSync(join(process.argv[2], name + '.json'), 'utf8'));
  const r = read('semantic');
  checkReports(read('product'), read('cortex'), r);
  console.log(
    r.mode,
    r.correct,
    r.unambiguous,
    'prohibited',
    r.violations,
    'families',
    Object.keys(r.families).length,
  );
}
