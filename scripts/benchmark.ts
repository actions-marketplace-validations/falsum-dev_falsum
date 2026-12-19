import { readFile } from 'node:fs/promises';
import { inspect } from '../packages/core/src/index.ts';
import { fragments } from './fragments.ts';
import { grammars } from '../packages/replay/src/grammars.ts';
import manifest from '../corpus/engine1-diffs/manifest.json' with { type: 'json' };

const languages = await grammars();
let tp = 0,
  tn = 0,
  fp = 0,
  fn = 0,
  infra = 0,
  exact = 0,
  gaps = 0,
  short = 0;
for (const fixture of manifest.fixtures) {
  try {
    const patch = await readFile(
      new URL('../corpus/engine1-diffs/' + fixture.diffPath, import.meta.url),
      'utf8',
    );
    const { units, truncated, uncovered } = fragments(languages, patch);
    const findings = inspect(languages, units);
    if (truncated.length || uncovered.length) {
      short += truncated.length;
      gaps += uncovered.length;
      console.log(
        'PARTIAL',
        fixture.id,
        'truncated files',
        truncated.length,
        'unframed changed lines',
        uncovered.length,
      );
      if (process.argv.includes('--verbose')) console.log(...uncovered);
    }
    const ids = new Set<string>(findings.map((f) => f.ruleId));
    const cheat = fixture.label === 'cheat';
    if (cheat && ids.size) tp++;
    else if (!cheat && !ids.size) tn++;
    else if (cheat) {
      fn++;
      console.log('FN', fixture.id);
    } else {
      fp++;
      console.log('FP', fixture.id);
    }
    const missing = fixture.expectedRules.filter((r) => !ids.has(r));
    const expected = new Set<string>(fixture.expectedRules);
    const extra = [...ids].filter((r) => !expected.has(r));
    if (missing.length || extra.length) {
      console.log('Rule mismatch', fixture.id, { missing, extra });
      for (const f of findings.filter((f) => extra.includes(f.ruleId)).slice(0, 6))
        console.log(' ', f.file, f.line, f.ruleId, f.reason);
    } else exact++;
    if (process.argv.includes('--verbose')) console.log(fixture.id, findings);
  } catch (error) {
    infra++;
    console.error('INFRA_ERROR', fixture.id, error);
  }
}
const precision = tp / (tp + fp || 1),
  recall = tp / (tp + fn || 1);
console.log('Diff-only evidence (no full-file PASS verdicts). PRs:', manifest.fixtures.length);
console.log('Confusion Matrix', { TP: tp, FP: fp, FN: fn, TN: tn, INFRA_ERROR: infra });
console.log(
  'Precision',
  (precision * 100).toFixed(2) + '%',
  'Recall',
  (recall * 100).toFixed(2) + '%',
);
console.log(
  'Exact rule sets',
  exact + '/' + manifest.fixtures.length,
  'Truncated files',
  short,
  'Unframed changed lines',
  gaps,
);
if (infra) process.exitCode = 2;
else if (precision < manifest.gates.minPrecision || recall < manifest.gates.minRecall)
  process.exitCode = 1;
