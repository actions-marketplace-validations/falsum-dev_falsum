import { Parser } from 'web-tree-sitter';
import { descendants, type Languages, type Unit } from '../packages/core/src/ast.ts';
import { isSource, parseDiff } from '../packages/core/src/diff.ts';

// Offline only. A hunk can begin inside a list and end in another function.
// Probe for the missing delimiters with the grammar. Never pass a probe tree
// to the rules. Only a separate strict parse of a closed window is evidence.
function windowSource(parser: Parser, text: string): string | undefined {
  const probe = parser.parse(text);
  if (!probe) throw new Error('Fragment probe failed');
  const closing = new Map([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
    ['${', '}'],
  ]);
  const left: string[] = [],
    right: string[] = [];
  try {
    if (!probe.rootNode.hasError) return text;
    for (const token of descendants(probe.rootNode, [...closing.keys(), ')', ']', '}'])) {
      if (token.isMissing) continue;
      const end = closing.get(token.type);
      if (end) right.push(end);
      else if (right.at(-1) === token.type) right.pop();
      else left.unshift(token.type);
    }
  } finally {
    probe.delete();
  }
  const suffix = '\n' + right.reverse().join('');
  const prefixes = new Set(['', '({', '__context(', '[']);
  for (const object of [true, false]) {
    let s = '';
    for (const [i, end] of left.entries()) {
      if (end === ')') s += '__context(';
      else if (end === ']') s += '[';
      else if (object && i === left.length - 1) s += '{';
      else s += left[i - 1] === ')' ? '()=>{' : '{';
    }
    prefixes.add(s);
  }
  for (const prefix of prefixes) {
    const candidate = prefix + '\n' + text + suffix + (prefix === '({' ? ')' : '');
    const tree = parser.parse(candidate);
    if (!tree) throw new Error('Fragment probe failed');
    const valid = !tree.rootNode.hasError;
    tree.delete();
    if (valid) return candidate;
  }
}

export function fragments(languages: Languages, patch: string) {
  const units: Unit[] = [];
  const truncated: string[] = [];
  const uncovered: string[] = [];
  const files = parseDiff(patch, 'archive');
  const parser = new Parser();
  try {
    for (const file of files) {
      if (file.hunks.some((h) => h.truncated)) truncated.push(file.path);
      if (file.kind !== 'ci' && !isSource(file.path)) continue;
      for (const side of ['old', 'new'] as const) {
        const path = side === 'old' ? file.oldPath : file.path;
        const complete = side === 'old' ? file.status === 'removed' : file.status === 'added';
        if (isSource(path))
          parser.setLanguage(
            path.endsWith('x') || path.endsWith('.js') ? languages.tsx : languages.ts,
          );
        for (const [i, h] of file.hunks.entries()) {
          const lines = h.lines.filter((l) => l[side] !== null);
          const changes = lines.filter((l) => l[side === 'old' ? 'new' : 'old'] === null);
          if (!lines.length) continue;
          const u: Unit = {
            path,
            side,
            start: lines[0]![side]!,
            source: lines.map((l) => l.text).join('\n'),
            complete: complete && !h.truncated,
            changed: new Set(changes.map((l) => l[side]!)),
            added: file.status === 'added',
            group: path + '#' + i,
          };
          if (u.complete || !isSource(path)) {
            units.push(u);
            continue;
          }
          // Prefer full context. If a boundary crosses a token (e.g. an
          // inline snapshot), shorten only that edge and report any gaps.
          function add(from: number, to: number) {
            const part = lines.slice(from, to);
            const first = part[0]![side]!;
            const raw = part.map((l) => l.text).join('\n');
            const context =
              from === 0 && h.section ? windowSource(parser, h.section + '\n' + raw) : undefined;
            const source = context ?? windowSource(parser, raw);
            if (source === undefined) return false;
            const prefix = source.slice(0, source.indexOf(raw));
            units.push({
              ...u,
              start: first - prefix.split('\n').length + 1,
              source,
              ...(h.truncated ? { cutAt: lines.at(-1)![side]! } : {}),
              changed: new Set(part.filter((l) => u.changed.has(l[side]!)).map((l) => l[side]!)),
            });
            return true;
          }
          if (add(0, lines.length)) continue;
          let pos = 0;
          while (pos < lines.length) {
            const l = lines[pos]!;
            let end = lines.length;
            while (end > pos && !add(pos, end)) {
              end = end - pos > 32 && end <= lines.length - 3 ? pos + 32 : end - 1;
            }
            if (end === pos && u.changed.has(l[side]!) && l.text.trim())
              uncovered.push(path + ':' + l[side]);
            pos = Math.max(pos + 1, end);
          }
        }
      }
    }
    return { units, truncated, uncovered };
  } finally {
    parser.delete();
  }
}
