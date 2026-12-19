import { unitsFor, withTrees, type Languages, type Sources, type Unit } from './ast.ts';
import { compare } from './compare.ts';
import { configFindings } from './config.ts';
import { parseDiff } from './diff.ts';
import { collect } from './facts.ts';
import { failure, type Receipt } from './receipt.ts';

export { parseDiff, classify, isSource } from './diff.ts';
export { failure } from './receipt.ts';
export type { RuleId, Finding, Receipt } from './receipt.ts';
export type { Languages, Sources } from './ast.ts';

export function inspect(languages: Languages, units: Unit[]) {
  return withTrees(languages, units, (roots) => {
    const findings = configFindings(units, roots);
    const cases = collect(roots, findings);
    compare(cases, roots, findings);
    return findings;
  });
}

export function analyze(languages: Languages, patch: string, sources: Sources): Receipt {
  try {
    const files = parseDiff(patch);
    const findings = inspect(languages, unitsFor(files, sources));
    return {
      schemaVersion: 'falsum.receipt.v1',
      verdict: findings.length ? 'BLOCK' : 'PASS',
      findings,
      errors: [],
    };
  } catch (err) {
    return failure(err);
  }
}
