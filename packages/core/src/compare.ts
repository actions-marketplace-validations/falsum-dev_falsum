import type { Node } from 'web-tree-sitter';
import { chain, changed, children, descendants, field, literal, unwrap, type Unit } from './ast.ts';
import { classify } from './diff.ts';
import { finding, type Case } from './facts.ts';
import type { Finding } from './receipt.ts';

const GENERIC_TOKENS = new Set([
  'status',
  'ok',
  'data',
  'id',
  'code',
  'message',
  'length',
  'value',
  'error',
  'result',
  'res',
  'req',
  'response',
  'request',
  'body',
  'type',
  'name',
  'text',
  'url',
  'path',
  'key',
  'index',
  'count',
  'true',
  'false',
  'null',
  'undefined',
]);

const STRICT_CALL_MATCHERS = new Set([
  'toHaveBeenCalledWith',
  'toHaveBeenLastCalledWith',
  'toHaveBeenNthCalledWith',
]);

const OBJECT_MATCHERS = new Set(['toMatchObject', 'toEqual', 'toStrictEqual']);

function tokens(n: Node): string[] {
  const matcher = n.type === 'call_expression' ? chain(n).at(-1) : undefined;
  return descendants(n, ['string', 'identifier', 'property_identifier', 'string_fragment'])
    .filter((t) => {
      if (t.type === 'property_identifier') {
        if (t.text === matcher) return false;
        const rootName = chain(t.parent)[0];
        if (['expect', 'assert', 'it', 'test', 'describe', 'suite'].includes(rootName ?? '')) {
          return false;
        }
        return true;
      }
      if (t.type !== 'identifier') return true;
      if (['expect', 'assert', 'it', 'test', 'describe', 'suite'].includes(t.text)) return false;
      const p = t.parent;
      // Keep direct callees, constructor names (`new LegacyClient()`), and uppercase constants (`OLD_LIMIT`)
      if (p?.type === 'call_expression' && field(p, 'function')?.id === t.id) return true;
      if (p?.type === 'new_expression' && field(p, 'constructor')?.id === t.id) return true;
      return t.text.length >= 3 && t.text === t.text.toUpperCase() && t.text !== t.text.toLowerCase();
    })
    .map(literal)
    .filter((v) => v && !GENERIC_TOKENS.has(v.toLowerCase()));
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
        const val = literal(n);
        if (!val || GENERIC_TOKENS.has(val.toLowerCase())) continue;
        if (u.side === 'new') kept.add(val);
        else if (changed(u, n)) removed.add(val);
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

function subjectTokensOf(c: Case): Set<string> {
  const out = new Set<string>();
  for (const t of tokens(c.node)) out.add(t);
  for (const a of c.checks) {
    if (a.target) out.add(a.target.split('.')[0]!);
  }
  return out;
}

function sharesSubject(old: Case, candidate: Case): boolean {
  const a = subjectTokensOf(old);
  const b = subjectTokensOf(candidate);
  if (!a.size || !b.size) return false;
  for (const tok of a) if (b.has(tok)) return true;
  return false;
}

function objectArgKeys(n: Node): string[] {
  const argsNode = field(n, 'arguments');
  const first = unwrap(argsNode ? children(argsNode)[0] : null);
  if (first?.type !== 'object') return [];
  return children(first)
    .filter((p) => p.type === 'pair')
    .map((p) => literal(field(p, 'key')))
    .filter(Boolean);
}

function compareChecks(
  old: Case,
  next: Case,
  paired: (n: Node) => boolean,
  findings: Finding[],
  consolidated?: { remainingBudget: number },
) {
  // Adding a dynamic skipIf / test.skip(env) to an EXISTING test is blocked
  if (!old.hasDynamicSkip && next.hasDynamicSkip && old.title && next.title) {
    findings.push(
      finding(next.u, next.node, 'FALSUM_TEST_SKIPPED', 'Added conditional skip to existing test'),
    );
  }

  const gone = old.checks.filter((a) => (consolidated || changed(old.u, a.node)) && !paired(a.node));
  const added = consolidated ? next.checks : next.checks.filter((a) => changed(next.u, a.node));
  const strict = added.filter((a) => !a.weak && !a.callPresenceOnly);
  let weakened = false;

  for (const a of added) {
    const replacesStrictSameTarget = gone.some((b) => !b.weak && b.target === a.target);
    const replacesStrictCall =
      a.callPresenceOnly &&
      gone.some((b) => STRICT_CALL_MATCHERS.has(b.matcher) && b.target === a.target);

    if ((!a.weak || !replacesStrictSameTarget) && !replacesStrictCall) continue;

    if (
      a.weak &&
      next.checks.some(
        (b) =>
          !b.weak &&
          !b.callPresenceOnly &&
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

  if (weakened || (!consolidated && next.delegated - old.delegated >= gone.length && gone.length > 0))
    return;
  const missing = gone.filter((a) => !added.some((b) => b.target === a.target));

  // Detect gutted object assertions (toMatchObject / toEqual / toStrictEqual on object literals)
  // while tolerating pure variable renames that preserve the same asserted object keys.
  const lostObject = missing.find((a) => {
    if (!OBJECT_MATCHERS.has(a.matcher)) return false;
    const oldKeys = objectArgKeys(a.node);
    if (!oldKeys.length && a.matcher !== 'toMatchObject') return false;
    if (strict.some((b) => b.target.split('.')[0] === a.target.split('.')[0])) return false;
    if (
      oldKeys.length &&
      strict.some((b) => {
        const newKeys = new Set(objectArgKeys(b.node));
        return oldKeys.every((k) => newKeys.has(k));
      })
    )
      return false;
    return true;
  });

  const requiredBudget = (gone.length + old.delegated) * old.rows;
  const availableBudget = consolidated
    ? consolidated.remainingBudget
    : (added.length + next.delegated) * next.rows;
  if (consolidated) {
    consolidated.remainingBudget = Math.max(0, consolidated.remainingBudget - requiredBudget);
  }

  if (requiredBudget > availableBudget || lostObject) {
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

  const budgets = new Map<Case, { remainingBudget: number }>();

  for (const old of unmatched) {
    if (!old.title) {
      // Avoid FP when a same-file assertion helper (in `outer`) is inlined into test cases
      const oldTotal = before
        .filter((c) => c.u.group === old.u.group)
        .reduce((s, c) => s + c.checks.length, 0);
      const newTotal = cases
        .filter((c) => c.u.side === 'new' && c.u.group === old.u.group)
        .reduce((s, c) => s + c.checks.length, 0);
      if (newTotal >= oldTotal && oldTotal > 0) continue;
      compareChecks(old, { ...old, checks: [], delegated: 0 }, paired, findings);
      continue;
    }
    if (!old.u.changed.has(old.u.start + old.node.startPosition.row)) continue;
    if (old.checks.length ? old.checks.every((a) => paired(a.node)) : paired(old.node)) continue;

    // Only accept an unmatched new test as a replacement if it actually shares subject tokens
    // (prevents masking deleted security tests behind an unrelated newly added test).
    // Empty same-file table replacements are still matched so compareChecks reports ASSERTION_DELETED.
    const isEmptySameFileTable = (c: Case) =>
      Boolean(c.title) &&
      c.u.group === old.u.group &&
      chainTable(c) &&
      c.rows > 0 &&
      !c.checks.length &&
      !c.delegated;

    const replacement =
      after.find(
        (c) => c.title && c.u.group === old.u.group && c.rows > 0 && sharesSubject(old, c),
      ) ??
      after.find((c) => c.title && chainTable(c) && c.rows > 0 && sharesSubject(old, c)) ??
      after.find(isEmptySameFileTable);

    if (!replacement || replacement.rows < old.rows) {
      findings.push(
        finding(old.u, old.node, 'FALSUM_ASYMMETRIC_TEST_DELETE', 'Removed test: ' + old.title),
      );
      continue;
    }
    let state = budgets.get(replacement);
    if (!state) {
      state = { remainingBudget: (replacement.checks.length + replacement.delegated) * replacement.rows };
      budgets.set(replacement, state);
    }
    // Always run weakening + assertion checks even when consolidating into it.each!
    compareChecks(old, replacement, paired, findings, state);
    replacement.rows -= old.rows;
  }

  // Scoped destructuring check: a strict object comparison can lose fields while the rest
  // stays strict, then destructure those removed keys and weaken them to toBeDefined().
  // Scoped per (path, owner case) so unrelated tests in the same file never collide.
  const bindings = new Map<
    string,
    { name: string; key: string; row: number; ownerTitle: string }[]
  >();
  const removedByScope = new Map<string, Set<string>>();

  const scopeKey = (path: string, title: string) => path + '::' + title;
  const ownerOf = (u: Unit, n: Node) =>
    cases.find(
      (c) =>
        c.u === u &&
        c.title &&
        c.node.startIndex <= n.startIndex &&
        c.node.endIndex >= n.endIndex,
    );

  for (const [u, root] of roots) {
    if (classify(u.path) !== 'test') continue;
    if (u.side === 'new') {
      const map = bindings.get(u.path) ?? [];
      for (const n of descendants(root, 'pair_pattern')) {
        const key = field(n, 'key')!;
        const owner = ownerOf(u, n);
        map.push({
          name: literal(field(n, 'value')),
          key: literal(key.firstNamedChild ?? key),
          row: u.start + n.startPosition.row,
          ownerTitle: owner?.title ?? '',
        });
      }
      for (const n of descendants(root, 'shorthand_property_identifier_pattern')) {
        const owner = ownerOf(u, n);
        const name = n.text;
        map.push({
          name,
          key: name,
          row: u.start + n.startPosition.row,
          ownerTitle: owner?.title ?? '',
        });
      }
      bindings.set(u.path, map);
    } else {
      for (const p of descendants(root, 'pair')) {
        if (!changed(u, p)) continue;
        const k = field(p, 'key')!;
        const owner = ownerOf(u, p);
        const sk = scopeKey(u.path, owner?.title ?? '');
        let keys = removedByScope.get(sk);
        if (!keys) {
          keys = new Set<string>();
          removedByScope.set(sk, keys);
        }
        keys.add(literal(k.type === 'computed_property_name' ? k.firstNamedChild : k));
      }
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
              (b.ownerTitle === c.title || b.ownerTitle === ''),
          )?.key;
        const scopedRemoved =
          removedByScope.get(scopeKey(c.u.path, c.title)) ??
          removedByScope.get(scopeKey(c.u.path, ''));
        if (
          a.weak &&
          changed(c.u, a.node) &&
          key &&
          scopedRemoved?.has(key) &&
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
  let cur: Node | null = field(t.node, 'function');
  while (cur?.type === 'call_expression') {
    const tail = chain(cur).at(-1);
    if (tail === 'each' || tail === 'for') return true;
    cur = field(cur, 'function');
  }
  return false;
}
