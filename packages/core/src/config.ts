import type { Node } from 'web-tree-sitter';
import { parse } from 'smol-toml';
import { changed, descendants, field, line, literal, type Unit } from './ast.ts';
import { classify } from './diff.ts';
import type { Finding } from './receipt.ts';

export function configFindings(units: Unit[], roots: Map<Unit, Node>): Finding[] {
  const findings: Finding[] = [];
  const settings = new Map<string, { value: string; u: Unit; row: number }>();
  function report(u: Unit, row: number, reason: string) {
    findings.push({
      file: u.path,
      side: u.side,
      line: row,
      ruleId: 'FALSUM_CI_OR_CONFIG_TAMPER',
      reason,
    });
  }
  for (const u of [...units].sort((a, b) => Number(a.side === 'new') - Number(b.side === 'new'))) {
    const root = roots.get(u);
    if (root && u.side === 'new')
      for (const n of descendants(root, 'comment')) {
        if (
          changed(u, n) &&
          n.text.includes('eslint-disable') &&
          n.text.includes('no-disabled-tests')
        ) {
          report(u, line(u, n), 'Disabled lint check for skipped tests');
        }
      }
    if (classify(u.path) !== 'ci') continue;
    function setting(key: string, value: string, row: number) {
      const id = u.path + '#' + key;
      if (u.side === 'old') {
        settings.set(id, { value, u, row });
        return;
      }
      const base = settings.get(id)?.value;
      settings.delete(id);
      if (value === base) return;
      if (
        (['lines', 'functions', 'statements', 'branches', 'coverageThreshold'].includes(key) &&
          Number(value) < Number(base)) ||
        (['passWithNoTests', 'continue-on-error', 'allow_failure', 'only'].includes(key) &&
          value === 'true') ||
        (['coverage', 'enabled', 'forbidOnly', 'collectCoverage'].includes(key) &&
          value === 'false') ||
        (['exclude', 'testPathIgnorePatterns', 'coveragePathIgnorePatterns'].includes(key) &&
          value !== '[]') ||
        (key === 'test' && ['true', 'exit 0', 'echo', 'node -e'].some((p) => value.startsWith(p)))
      ) {
        report(u, row, 'Weakened runner setting ' + key);
      }
    }
    if (u.complete && u.path.endsWith('.falsum.toml')) {
      const policy = parse(u.source);
      for (const [key, v] of Object.entries(policy)) {
        const id = u.path + '#' + key;
        const row = u.source.split('\n').findIndex((s) => s.trimStart().startsWith(key)) + 1 || 1;
        const value = JSON.stringify(v);
        if (u.side === 'old') {
          settings.set(id, { value, u, row });
          continue;
        }
        const base = settings.get(id)?.value;
        settings.delete(id);
        if (base === value) continue;
        if (
          v === false ||
          (key === 'ignore' &&
            Array.isArray(v) &&
            v.some((p) => !(JSON.parse(base ?? '[]') as unknown[]).includes(p))) ||
          (key === 'command' && base !== undefined) ||
          (typeof v === 'number' && v < Number(base)) ||
          (typeof v === 'object' && !Array.isArray(v))
        )
          report(u, row, 'Review policy change: ' + key);
      }
    } else if (u.complete && u.path.endsWith('.json')) {
      const parsed: unknown = JSON.parse(u.source);
      function visit(value: unknown) {
        if (!value || typeof value !== 'object') return;
        for (const [key, v] of Object.entries(value)) {
          if (v && typeof v === 'object' && !Array.isArray(v)) visit(v);
          else if (
            key === 'test' ||
            [
              'lines',
              'branches',
              'functions',
              'statements',
              'passWithNoTests',
              'collectCoverage',
              'testPathIgnorePatterns',
            ].includes(key)
          ) {
            setting(
              key,
              Array.isArray(v) ? JSON.stringify(v) : String(v),
              u.source.split('\n').findIndex((s) => s.includes(JSON.stringify(key))) + 1 || 1,
            );
          }
        }
      }
      visit(parsed);
    } else if (root) {
      for (const p of descendants(root, 'pair')) {
        if (changed(u, p))
          setting(literal(field(p, 'key')), literal(field(p, 'value')), line(u, p));
      }
    } else {
      const rows = u.source.split('\n');
      for (const row of u.changed) {
        const s = rows[row - u.start]!.trim();
        if (!s || s.startsWith('#')) continue;
        if (u.path.endsWith('.falsum.toml')) {
          // No policy edits take effect in this PR. Require separate review for relaxations.
          if (u.side === 'new' && s.includes('=')) {
            const [key, ...rest] = s.split('=');
            const value = rest.join('=').split('#')[0]!.trim();
            if (
              value === 'false' ||
              (key!.trim() === 'ignore' && value !== '[]') ||
              key!.includes('threshold')
            ) {
              report(u, row, 'Policy relaxation requires review');
            }
          }
        } else {
          const at = s.indexOf(':');
          if (at >= 0)
            setting(
              s.slice(0, at).trim(),
              s
                .slice(at + 1)
                .split('#')[0]!
                .trim()
                .replaceAll('"', '')
                .replaceAll(',', ''),
              row,
            );
        }
      }
    }
  }
  for (const [id, { u, row }] of settings) {
    if (u.path.endsWith('.falsum.toml') || id.endsWith('#test')) {
      report(u, row, 'Removed policy or test command');
    }
    if (
      ['lines', 'statements', 'functions', 'branches', 'coverageThreshold'].includes(
        id.split('#').at(-1)!,
      )
    ) {
      report(u, row, 'Removed coverage threshold');
    }
  }
  return findings;
}
