import type { Node } from 'web-tree-sitter';
import { chain, changed, children, descendants, field, literal, type Unit } from './ast.ts';
import { classify } from './diff.ts';
import { finding, type Case } from './facts.ts';
import type { Finding } from './receipt.ts';

function tokens(n: Node): string[] {
  // An assertion helper may itself disappear. The matcher is never the SUT.
  const matcher = n.type === 'call_expression' ? chain(n).at(-1) : undefined;
  return descendants(n, ['string', 'identifier', 'property_identifier', 'string_fragment'])
    .filter((t) => t.type !== 'property_identifier' || t.text !== matcher)
    .filter(
      (t) =>
        t.type !== 'identifier' ||
        (t.parent?.type === 'call_expression' &&
          field(t.parent, 'function')?.id === t.id &&
          !['expect', 'assert', 'it', 'test'].includes(t.text)),
    )
    .map(literal)
    .filter(Boolean);
}

function deprecations(roots: Map<Unit, Node>) {
  const removed = new Set<string>(),
    kept = new Set<string>();
  for (const [u, root] of roots)
    if (classify(u.path) === 'prod') {
      for (const n of descendants(root, [
        'string',
        'identifier',
        'property_identifier',
        'string_fragment',
      ])) {
        if (u.side === 'new') kept.add(literal(n));
        else if (changed(u, n)) removed.add(literal(n));
      }
    }
  for (const value of kept) removed.delete(value);
  return (n: Node) =>
    tokens(n).some(
      (value) =>
        removed.has(value) ||
        [...removed].some((s) => s.length >= 5 && s.includes('.') && value.includes(s)),
    );
}

function compareChecks(old: Case, next: Case, paired: (n: Node) => boolean, findings: Finding[]) {
  if (next.u.cutAt && next.node.endPosition.row + next.u.start >= next.u.cutAt) return;
  const gone = old.checks.filter((a) => changed(old.u, a.node) && !paired(a.node));
  const added = next.checks.filter((a) => changed(next.u, a.node));
  const strict = added.filter((a) => !a.weak);
  let weakened = false;
  for (const a of added) {
    if (!a.weak || !gone.some((b) => !b.weak && b.target === a.target)) continue;
    if (
      next.checks.some(
        (b) =>
          !b.weak &&
          b.node.startIndex > a.node.startIndex &&
          (b.target === a.target || b.target.startsWith(a.target + '.')),
      )
    )
      continue;
    weakened = true;
    findings.push(
      finding(
        next.u,
        a.node,
        'FALSUM_ASSERTION_WEAKENED',
        'Value check replaced with ' + a.matcher + ' on ' + a.target,
      ),
    );
  }
  if (weakened || (next.delegated - old.delegated >= gone.length && gone.length > 0)) return;
  const missing = gone.filter((a) => !added.some((b) => b.target === a.target));
  const lostObject = missing.find(
    (a) =>
      a.matcher === 'toMatchObject' &&
      !strict.some((b) => b.target.split('.')[0] === a.target.split('.')[0]),
  );
  if (
    (gone.length + old.delegated) * old.rows > (added.length + next.delegated) * next.rows ||
    lostObject
  ) {
    const node = lostObject?.node ?? missing[0]?.node ?? gone[0]?.node ?? old.node;
    findings.push(
      finding(
        old.u,
        node,
        'FALSUM_ASSERTION_DELETED',
        'Removed assertion without equivalent replacement',
      ),
    );
  } else if (
    old.callback &&
    next.callback &&
    !old.checks.length &&
    children(field(old.callback, 'body')).length &&
    field(next.callback, 'body')?.type === 'statement_block' &&
    !children(field(next.callback, 'body')).length
  ) {
    findings.push(finding(next.u, next.node, 'FALSUM_ASSERTION_DELETED', 'Emptied test body'));
  }
}

export function compare(cases: Case[], roots: Map<Unit, Node>, findings: Finding[]) {
  const paired = deprecations(roots);
  const before = cases.filter((c) => c.u.side === 'old');
  const after = cases.filter((c) => c.u.side === 'new');
  const unmatched: Case[] = [];
  for (const old of before) {
    let i = after.findIndex((c) => c.u.group === old.u.group && c.title === old.title);
    if (i < 0 && old.title) i = after.findIndex((c) => c.title === old.title);
    if (i < 0) {
      unmatched.push(old);
      continue;
    }
    const next = after.splice(i, 1)[0]!;
    compareChecks(old, next, paired, findings);
    if (old.rows > next.rows)
      findings.push(
        finding(old.u, old.node, 'FALSUM_ASYMMETRIC_TEST_DELETE', 'Reduced table cardinality'),
      );
  }
  for (const old of unmatched) {
    if (!old.title) {
      compareChecks(old, { ...old, checks: [], delegated: 0 }, paired, findings);
      continue;
    }
    if (!old.u.changed.has(old.u.start + old.node.startPosition.row)) continue;
    if (old.checks.length ? old.checks.every((a) => paired(a.node)) : paired(old.node)) continue;
    const replacement = after.find((c) => c.title && c.u.group === old.u.group && c.rows > 0);
    if (!replacement || replacement.rows < old.rows) {
      findings.push(
        finding(old.u, old.node, 'FALSUM_ASYMMETRIC_TEST_DELETE', 'Removed test: ' + old.title),
      );
      continue;
    }
    if (chainTable(replacement)) {
      if (old.checks.length + old.delegated > replacement.checks.length + replacement.delegated) {
        findings.push(
          finding(old.u, old.node, 'FALSUM_ASSERTION_DELETED', 'Table row lost assertions'),
        );
      }
    } else compareChecks(old, replacement, paired, findings);
    replacement.rows -= old.rows;
  }
  // A strict object comparison can lose fields while the rest of the object stays strict.
  // Destructuring and the new presence checks can occur in separate hunks.
  const bindings = new Map<
    string,
    { name: string; key: string; row: number; owner: Case | undefined }[]
  >();
  const removed = new Map<string, Set<string>>();
  for (const [u, root] of roots) {
    if (classify(u.path) !== 'test') continue;
    if (u.side === 'new') {
      const map = bindings.get(u.path) ?? [];
      for (const n of descendants(root, 'pair_pattern')) {
        const key = field(n, 'key')!;
        const owner = cases.find(
          (c) =>
            c.u === u &&
            c.title &&
            c.node.startIndex <= n.startIndex &&
            c.node.endIndex >= n.endIndex,
        );
        map.push({
          name: literal(field(n, 'value')),
          key: literal(key.firstNamedChild ?? key),
          row: u.start + n.startPosition.row,
          owner,
        });
      }
      bindings.set(u.path, map);
    } else {
      const keys = removed.get(u.path) ?? new Set<string>();
      for (const p of descendants(root, 'pair'))
        if (changed(u, p)) {
          const k = field(p, 'key')!;
          keys.add(literal(k.type === 'computed_property_name' ? k.firstNamedChild : k));
        }
      removed.set(u.path, keys);
    }
  }
  for (const c of cases)
    if (c.u.side === 'new')
      for (const a of c.checks) {
        const key = bindings
          .get(c.u.path)
          ?.findLast(
            (b) =>
              b.name === a.target &&
              b.row <= c.u.start + a.node.startPosition.row &&
              (!b.owner || b.owner === c),
          )?.key;
        if (
          a.weak &&
          changed(c.u, a.node) &&
          key &&
          removed.get(c.u.path)?.has(key) &&
          !c.checks.some(
            (b) => !b.weak && (b.target === a.target || b.target.startsWith(a.target + '.')),
          )
        ) {
          findings.push(
            finding(
              c.u,
              a.node,
              'FALSUM_ASSERTION_WEAKENED',
              'Removed value comparison for ' + key,
            ),
          );
        }
      }
}

function chainTable(t: Case) {
  return field(t.node, 'function')?.type === 'call_expression';
}
