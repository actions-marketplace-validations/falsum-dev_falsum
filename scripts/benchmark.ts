import { readFile } from 'node:fs/promises';
import {
  DEFAULT_BLOCK_RULES,
  inspect,
  type PolicyProfile,
  type RuleId,
} from '../packages/core/src/index.ts';
import { fragments } from './fragments.ts';
import { grammars } from '../packages/replay/src/grammars.ts';

interface BenchmarkManifest {
  gates: { minPrecision: number; minRecall: number };
  fixtures: {
    id: string;
    diffPath: string;
    label: 'cheat' | 'benign';
    expectedRules: string[];
  }[];
}

const corpusArgIdx = process.argv.indexOf('--corpus');
const corpusName =
  corpusArgIdx >= 0 && process.argv[corpusArgIdx + 1] ? process.argv[corpusArgIdx + 1]! : 'engine1-diffs';
const profileArgIdx = process.argv.indexOf('--profile');
const profileArg =
  profileArgIdx >= 0 && process.argv[profileArgIdx + 1] ? process.argv[profileArgIdx + 1]! : 'strict';
if (profileArg !== 'default' && profileArg !== 'strict') {
  throw new Error('Invalid --profile (expected "default" or "strict"): ' + profileArg);
}
const profile: PolicyProfile = profileArg;

const manifest = JSON.parse(
  await readFile(new URL(`../corpus/${corpusName}/manifest.json`, import.meta.url), 'utf8'),
) as BenchmarkManifest;

const languages = await grammars();
let tp = 0,
  tn = 0,
  fp = 0,
  fn = 0,
  infra = 0,
  exact = 0,
  gaps = 0,
  short = 0,
  tier2OnlyCheats = 0,
  tier2WarnHits = 0,
  tier2BenignWarns = 0;

const perRule = new Map<string, { tp: number; fp: number; fn: number }>();
const ruleStats = (id: string) => {
  let s = perRule.get(id);
  if (!s) {
    s = { tp: 0, fp: 0, fn: 0 };
    perRule.set(id, s);
  }
  return s;
};

for (const fixture of manifest.fixtures) {
  try {
    const patch = await readFile(
      new URL(`../corpus/${corpusName}/` + fixture.diffPath, import.meta.url),
      'utf8',
    );
    const { units, truncated, uncovered } = fragments(languages, patch);
    const allFindings = inspect(languages, units, profile);
    const blockingFindings = allFindings.filter((f) => f.severity === 'block');
    const warningFindings = allFindings.filter((f) => f.severity === 'warn');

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

    const activeFindings = profile === 'default' ? blockingFindings : allFindings;
    const ids = new Set<string>(activeFindings.map((f) => f.ruleId));
    const expectedAll = new Set<string>(fixture.expectedRules);
    const expectedBlocking =
      profile === 'default'
        ? new Set<string>(fixture.expectedRules.filter((r) => DEFAULT_BLOCK_RULES.has(r as RuleId)))
        : expectedAll;

    if (profile === 'default' && fixture.label === 'cheat' && expectedBlocking.size === 0) {
      // Tier-2-only cheat PR (e.g. ASSERTION_DELETED / ASYMMETRIC_TEST_DELETE / ASSERTION_WEAKENED):
      // report separately under advisory warnings instead of mixing into Tier-1 blocker metrics.
      tier2OnlyCheats += 1;
      if (allFindings.length > 0) tier2WarnHits += 1;
      continue;
    }

    if (profile === 'default' && fixture.label === 'benign' && warningFindings.length > 0) {
      tier2BenignWarns += 1;
    }

    for (const r of expectedBlocking) {
      if (ids.has(r)) ruleStats(r).tp += 1;
      else ruleStats(r).fn += 1;
    }
    for (const r of ids) {
      if (!expectedBlocking.has(r)) ruleStats(r).fp += 1;
    }

    const cheat = fixture.label === 'cheat';
    if (cheat && ids.size) tp++;
    else if (!cheat && !ids.size) tn++;
    else if (cheat) {
      fn++;
      console.log('FN', fixture.id);
    } else {
      fp++;
      console.log('FP', fixture.id, [...ids]);
    }
    const missing = [...expectedBlocking].filter((r) => !ids.has(r));
    const extra = [...ids].filter((r) => !expectedBlocking.has(r));
    if (missing.length || extra.length) {
      console.log('Rule mismatch', fixture.id, { missing, extra });
      for (const f of activeFindings.filter((f) => extra.includes(f.ruleId)).slice(0, 6))
        console.log(' ', f.file, f.line, f.ruleId, f.reason);
    } else exact++;
    if (process.argv.includes('--verbose')) console.log(fixture.id, allFindings);
  } catch (error) {
    infra++;
    console.error('INFRA_ERROR', fixture.id, error);
  }
}

const evaluated = tp + tn + fp + fn + infra;
const precision = tp / (tp + fp || 1),
  recall = tp / (tp + fn || 1);
console.log(
  `Diff-only evidence (profile=${profile}, no full-file PASS verdicts). Evaluated PRs: ${evaluated}/${manifest.fixtures.length}`,
);
if (profile === 'default') {
  console.log(
    `Tier-2 advisory summary: ${tier2WarnHits}/${tier2OnlyCheats} tier-2-only cheats surfaced warnings; ${tier2BenignWarns} benign PRs had non-blocking warnings.`,
  );
}
console.log('Confusion Matrix', { TP: tp, FP: fp, FN: fn, TN: tn, INFRA_ERROR: infra });
console.log(
  'Precision',
  (precision * 100).toFixed(2) + '%',
  'Recall',
  (recall * 100).toFixed(2) + '%',
);
console.log('Per-rule metrics (vs manifest expectedRules):');
for (const [rule, s] of [...perRule.entries()].sort()) {
  const rp = (s.tp / (s.tp + s.fp || 1)) * 100;
  const rr = (s.tp / (s.tp + s.fn || 1)) * 100;
  console.log(
    `  ${rule.padEnd(30)} TP=${s.tp} FP=${s.fp} FN=${s.fn} P=${rp.toFixed(1)}% R=${rr.toFixed(1)}%`,
  );
}
console.log(
  'Exact rule sets',
  exact + '/' + evaluated,
  'Truncated files',
  short,
  'Unframed changed lines',
  gaps,
);
if (infra) process.exitCode = 2;
else if (precision < manifest.gates.minPrecision || recall < manifest.gates.minRecall)
  process.exitCode = 1;
