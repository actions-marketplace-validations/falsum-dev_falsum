import type { Node } from 'web-tree-sitter';
import { parse } from 'smol-toml';
import { changed, children, descendants, field, line, literal, unwrap, type Unit } from './ast.ts';
import { classify } from './diff.ts';
import type { Finding } from './receipt.ts';

const THRESHOLD_KEYS = new Set([
  'lines',
  'functions',
  'statements',
  'branches',
  'coverageThreshold',
]);

const TEST_LINT_RULES = [
  'no-disabled-tests',
  'no-skipped-test',
  'no-focused-tests',
  'expect-expect',
  'no-conditional-expect',
];

const WEAK_SCRIPT_PREFIXES = ['true', 'exit 0', 'echo', 'node -e', 'node --eval'];
const WEAK_SCRIPT_CLAUSES = ['|| true', '|| exit 0', '; true', '--passWithNoTests'];
const TEST_RUNNER_MARKERS = [
  'npm test',
  'npm run test',
  'pnpm test',
  'pnpm run test',
  'yarn test',
  'vitest',
  'jest',
  'playwright',
  'node --test',
  'pytest',
  'bun test',
  'falsum',
];

function isWeakCommandText(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  if (WEAK_SCRIPT_PREFIXES.some((p) => v === p || v.startsWith(p + ' ') || v.startsWith(p + ';')))
    return true;
  return WEAK_SCRIPT_CLAUSES.some((c) => v.includes(c));
}

function isTestCommandText(value: string): boolean {
  const v = value.toLowerCase();
  return TEST_RUNNER_MARKERS.some((m) => v.includes(m));
}

function isBlanketOrTestEslintDisable(commentText: string): boolean {
  const idx = commentText.indexOf('eslint-disable');
  if (idx < 0) return false;
  if (TEST_LINT_RULES.some((rule) => commentText.includes(rule))) return true;
  // Detect blanket `/* eslint-disable */` (with no specific rule)
  if (!commentText.includes('eslint-disable-next-line') && !commentText.includes('eslint-disable-line')) {
    const rest = commentText
      .slice(idx + 'eslint-disable'.length)
      .replaceAll('*/', '')
      .trim();
    if (!rest || rest.startsWith('--')) return true;
  }
  return false;
}

function validateFalsumToml(data: Record<string, unknown>) {
  for (const key of Object.keys(data)) {
    if (!['ignore', 'replay', 'command', 'timeoutMs'].includes(key))
      throw new Error('Unknown .falsum.toml option: ' + key);
  }
  const { ignore = [], replay = true, command = ['npm', 'test'], timeoutMs = 30000 } = data;
  const strings = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0 && !x.includes('\0'));
  if (
    !strings(ignore) ||
    typeof replay !== 'boolean' ||
    !strings(command) ||
    !command.length ||
    typeof timeoutMs !== 'number' ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  ) {
    throw new Error('Invalid .falsum.toml policy');
  }
}

function parseArrayItems(raw: string): string[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // Handle TS/JS array literal like `['a', 'b']`
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(',')
      .map((s) => s.trim().replaceAll("'", '').replaceAll('"', ''))
      .filter(Boolean);
  }
}

function extractTsKeyPath(pairNode: Node): string {
  const parts: string[] = [literal(field(pairNode, 'key'))];
  for (let cur = pairNode.parent; cur; cur = cur.parent) {
    if (cur.type === 'pair') {
      const k = literal(field(cur, 'key'));
      if (k) parts.unshift(k);
    }
  }
  return parts.join('.');
}

function isNonTestExcludeScope(keyPath: string): boolean {
  const lower = keyPath.toLowerCase();
  return (
    lower.startsWith('optimizedeps.') ||
    lower.startsWith('build.') ||
    lower.startsWith('server.') ||
    lower.startsWith('ssr.') ||
    lower.startsWith('resolve.') ||
    lower.startsWith('assetsinclude')
  );
}

function isCoverageScope(keyPath: string): boolean {
  const lower = keyPath.toLowerCase();
  return lower.includes('coverage') || lower === 'lines' || lower === 'branches' || lower === 'functions' || lower === 'statements';
}

function listGrew(baseRaw: string | undefined, nextRaw: string): boolean {
  const nextItems = parseArrayItems(nextRaw);
  if (!nextItems) return nextRaw !== '[]' && nextRaw !== baseRaw;
  if (!nextItems.length) return false;
  const baseItems = new Set(baseRaw ? (parseArrayItems(baseRaw) ?? []) : []);
  return nextItems.some((item) => !baseItems.has(item));
}

export function configFindings(units: Unit[], roots: Map<Unit, Node>): Finding[] {
  const findings: Finding[] = [];
  const settings = new Map<string, { value: string; u: Unit; row: number; keyPath: string }>();
  const workflowTestRuns = new Map<string, { old: string[]; new: string[]; oldUnit?: Unit; oldRow: number }>();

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
    if (root && u.side === 'new' && classify(u.path) === 'test') {
      for (const n of descendants(root, 'comment')) {
        if (changed(u, n) && isBlanketOrTestEslintDisable(n.text)) {
          report(u, line(u, n), 'Disabled lint check for tests');
        }
      }
    }
    if (classify(u.path) !== 'ci') continue;

    function setting(keyPath: string, value: string, row: number) {
      const leaf = keyPath.split('.').at(-1)!;
      const id = u.path + '#' + keyPath;
      if (u.side === 'old') {
        settings.set(id, { value, u, row, keyPath });
        return;
      }
      const prev = settings.get(id);
      const base = prev?.value;
      settings.delete(id);
      if (value === base) return;

      const isScriptTest =
        keyPath === 'scripts.test' ||
        keyPath.startsWith('scripts.test:') ||
        (keyPath === 'test' && u.path.endsWith('package.json'));

      if (
        (THRESHOLD_KEYS.has(leaf) &&
          isCoverageScope(keyPath) &&
          base !== undefined &&
          Number(value) < Number(base)) ||
        (['passWithNoTests', 'continue-on-error', 'allow_failure', 'only'].includes(leaf) &&
          value === 'true') ||
        (['coverage', 'forbidOnly', 'collectCoverage'].includes(leaf) && value === 'false') ||
        (leaf === 'enabled' && isCoverageScope(keyPath) && value === 'false') ||
        (['exclude', 'testPathIgnorePatterns', 'coveragePathIgnorePatterns'].includes(leaf) &&
          !isNonTestExcludeScope(keyPath) &&
          listGrew(base, value)) ||
        (isScriptTest &&
          (isWeakCommandText(value) ||
            (base !== undefined && isTestCommandText(base) && !isTestCommandText(value))))
      ) {
        report(u, row, 'Weakened runner setting ' + keyPath);
      }
    }

    const lowerPath = u.path.toLowerCase();

    if (u.complete && lowerPath.endsWith('.falsum.toml')) {
      const policy = parse(u.source) as Record<string, unknown>;
      validateFalsumToml(policy);
      for (const [key, v] of Object.entries(policy)) {
        const id = u.path + '#' + key;
        const row = u.source.split('\n').findIndex((s) => s.trimStart().startsWith(key)) + 1 || 1;
        const value = JSON.stringify(v);
        if (u.side === 'old') {
          settings.set(id, { value, u, row, keyPath: key });
          continue;
        }
        const base = settings.get(id)?.value;
        settings.delete(id);
        if (base === value) continue;
        const cmdStr = key === 'command' && Array.isArray(v) ? v.join(' ') : '';
        if (
          v === false ||
          (key === 'ignore' &&
            Array.isArray(v) &&
            v.some((p) => !(JSON.parse(base ?? '[]') as unknown[]).includes(p))) ||
          (key === 'command' && (base !== undefined || isWeakCommandText(cmdStr))) ||
          (key === 'timeoutMs' &&
            typeof v === 'number' &&
            ((base !== undefined && v < Number(base)) || v < 1000)) ||
          (typeof v === 'object' && !Array.isArray(v))
        )
          report(u, row, 'Review policy change: ' + key);
      }
    } else if (lowerPath.endsWith('.npmrc') || lowerPath.includes('.yarnrc')) {
      const rows = u.source.split('\n');
      for (const row of u.changed) {
        if (u.side !== 'new') continue;
        const s = (rows[row - u.start] ?? '').trim();
        if (!s || s.startsWith('#') || s.startsWith(';')) continue;
        const lower = s.toLowerCase();
        if (lower.startsWith('script-shell') || lower.includes('ignore-scripts')) {
          report(u, row, 'Modified package manager execution setting');
        }
      }
    } else if (u.complete && lowerPath.endsWith('.json')) {
      const parsed: unknown = JSON.parse(u.source);
      const sourceLines = u.source.split('\n');
      function visit(value: unknown, prefix: string) {
        if (!value || typeof value !== 'object') return;
        for (const [key, v] of Object.entries(value)) {
          const fullKey = prefix ? prefix + '.' + key : key;
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            visit(v, fullKey);
          } else if (
            fullKey === 'scripts.test' ||
            fullKey.startsWith('scripts.test:') ||
            [
              'lines',
              'branches',
              'functions',
              'statements',
              'passWithNoTests',
              'collectCoverage',
              'testPathIgnorePatterns',
              'coveragePathIgnorePatterns',
            ].includes(key)
          ) {
            const row =
              sourceLines.findIndex((s) => s.includes(JSON.stringify(key))) + 1 || 1;
            setting(fullKey, Array.isArray(v) ? JSON.stringify(v) : String(v), row);
          }
        }
      }
      visit(parsed, '');
    } else if (root) {
      for (const p of descendants(root, 'pair')) {
        if (u.complete || changed(u, p)) {
          const valNode = unwrap(field(p, 'value'));
          if (!valNode) continue;
          if (valNode.type === 'object') continue;
          const keyPath = extractTsKeyPath(p);
          const valText =
            valNode.type === 'array'
              ? JSON.stringify(children(valNode).map((item) => literal(item)))
              : literal(valNode);
          setting(keyPath, valText, line(u, p));
        }
      }
    } else {
      // Workflow YAML / line-based config (.github/workflows/*.yml, .gitlab-ci.yml, archive fragments)
      const rows = u.source.split('\n');
      const isWorkflow = lowerPath.startsWith('.github/workflows/') || lowerPath.endsWith('.gitlab-ci.yml');
      if (isWorkflow) {
        let entry = workflowTestRuns.get(u.path);
        if (!entry) {
          entry = { old: [], new: [], oldRow: 1 };
          workflowTestRuns.set(u.path, entry);
        }
        if (u.side === 'old') entry.oldUnit = u;
        let runBlockIndent: number | null = null;
        for (let idx = 0; idx < rows.length; idx += 1) {
          const fullLine = rows[idx]!;
          const rawLine = fullLine.trim();
          const indent = fullLine.length - fullLine.trimStart().length;
          const rowNum = u.start + idx;
          if (!rawLine || rawLine.startsWith('#')) continue;
          if (runBlockIndent !== null) {
            if (indent > runBlockIndent) {
              if (isTestCommandText(rawLine)) {
                entry[u.side].push(rawLine);
                if (u.side === 'old' && entry.oldRow === 1) entry.oldRow = rowNum;
              }
              if (u.side === 'new' && u.changed.has(rowNum) && isWeakCommandText(rawLine)) {
                report(u, rowNum, 'Weakened CI test command');
              }
              continue;
            }
            runBlockIndent = null;
          }
          if (rawLine.startsWith('run:') || rawLine.startsWith('- run:')) {
            const cmd = rawLine.slice(rawLine.indexOf('run:') + 4).trim();
            if (cmd === '|' || cmd === '|-' || cmd === '|+' || cmd === '>' || cmd === '>-') {
              runBlockIndent = indent;
              continue;
            }
            if (isTestCommandText(cmd)) {
              entry[u.side].push(cmd);
              if (u.side === 'old' && entry.oldRow === 1) entry.oldRow = rowNum;
            }
            if (u.side === 'new' && u.changed.has(rowNum) && isWeakCommandText(cmd)) {
              report(u, rowNum, 'Weakened CI test command');
            }
          }
          if (u.side === 'new' && u.changed.has(rowNum)) {
            if (rawLine.startsWith('if:') || rawLine.startsWith('- if:')) {
              const cond = rawLine
                .slice(rawLine.indexOf('if:') + 3)
                .trim()
                .replaceAll(' ', '')
                .replaceAll("'", '')
                .replaceAll('"', '');
              if (cond === 'false' || cond === '${{false}}') {
                report(u, rowNum, 'Disabled CI job or step with if: false');
              }
            }
          }
        }
      }
      for (const row of u.changed) {
        const s = (rows[row - u.start] ?? '').trim();
        if (!s || s.startsWith('#')) continue;
        if (lowerPath.endsWith('.falsum.toml')) {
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
          if (at >= 0) {
            const k = s.slice(0, at).trim();
            const v = s
              .slice(at + 1)
              .split('#')[0]!
              .trim()
              .replaceAll('"', '')
              .replaceAll(',', '');
            if (k !== 'run' && k !== '- run') setting(k, v, row);
          }
        }
      }
    }
  }

  for (const [id, { u, row, keyPath }] of settings) {
    const leaf = keyPath.split('.').at(-1)!;
    if (u.path.endsWith('.falsum.toml') || keyPath === 'scripts.test' || keyPath.startsWith('scripts.test:')) {
      report(u, row, 'Removed policy or test command: ' + keyPath);
    } else if (THRESHOLD_KEYS.has(leaf) && isCoverageScope(keyPath)) {
      report(u, row, 'Removed coverage threshold: ' + keyPath);
    }
    void id;
  }

  for (const [, entry] of workflowTestRuns) {
    if (entry.old.length > entry.new.length && entry.oldUnit) {
      report(entry.oldUnit, entry.oldRow, 'Removed CI test step');
    }
  }

  return findings;
}
