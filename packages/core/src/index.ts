import {
  changed,
  descendants,
  moduleKey,
  unitsFor,
  withTrees,
  type Languages,
  type Sources,
  type Unit,
} from './ast.ts';
import { assertion } from './assertions.ts';
import { compare } from './compare.ts';
import { configFindings } from './config.ts';
import { classify, parseDiff, type FileDiff } from './diff.ts';
import { collect, helperImports } from './facts.ts';
import { failure, type Receipt } from './receipt.ts';

export { parseDiff, classify, isSource } from './diff.ts';
export type { FileDiff, Side } from './diff.ts';
export { moduleKey };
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

// The Git adapter resolves these module keys against the respective revision.
export function dependencies(languages: Languages, files: FileDiff[], sources: Sources) {
  const units = unitsFor(files, sources).filter(
    (u) => u.side === 'old' || classify(u.path) === 'test',
  );
  return withTrees(languages, units, (roots) => {
    const keys = {
      old: new Set<string>(),
      new: new Set<string>(),
      assertionModules: new Set<string>(),
      checkCallers: false,
    };
    for (const [u, root] of roots) {
      if (u.side === 'old' && descendants(root, 'call_expression').some((c) => assertion(c)))
        keys.assertionModules.add(u.path);
      if (classify(u.path) === 'test')
        for (const key of helperImports(root, u.path)) keys[u.side].add(key);
      if (
        u.side === 'old' &&
        descendants(root, 'export_statement').some((n) =>
          descendants(n, 'call_expression').some((c) => changed(u, c) && assertion(c)),
        )
      )
        keys.checkCallers = true;
    }
    return keys;
  });
}

export function analyze(
  languages: Languages,
  patch: string | FileDiff[],
  sources: Sources,
): Receipt {
  try {
    const files = typeof patch === 'string' ? parseDiff(patch) : patch;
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
