import { Parser } from 'web-tree-sitter';
import { descendants, type Languages, type Unit } from '../packages/core/src/ast.ts';
import { isSource, parseDiff, type Line } from '../packages/core/src/diff.ts';

// Offline only. A hunk can begin inside a list and end in another function.
// Probe for the missing delimiters with the grammar. Never pass a probe tree
// to the rules. Only a separate strict parse of a closed window is evidence.
// Deterministic tick budget avoids wall-clock non-determinism across machines.
function safeParse(parser: Parser, text: string, strict = false, maxTicks = 5000) {
  let ticks = 0;
  let tree: ReturnType<Parser['parse']> = null;
  try {
    tree = parser.parse(text, null, {
      progressCallback: (state) => (strict && state.hasError) || ++ticks > maxTicks,
    });
  } catch {
    parser.reset();
    return null;
  }
  if (!tree) parser.reset();
  return tree;
}

function windowSource(
  parser: Parser,
  text: string,
): { source: string; prefixLines: number } | undefined {
  const probe = safeParse(parser, text);
  if (!probe) return undefined;
  const closing = new Map([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
    ['${', '}'],
  ]);
  const left: string[] = [],
    right: string[] = [];
  try {
    if (!probe.rootNode.hasError) return { source: text, prefixLines: 0 };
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
  const suffixes = [suffix];
  const trimmed = text.trimEnd();
  if (trimmed.endsWith('+')) suffixes.push('""' + suffix);
  if (trimmed.endsWith(':')) suffixes.push('undefined' + suffix);
  const prefixes = new Set(['', '({', '__context(', '[']);
  // Only synthesize `try {` when the hunk closes the `catch` block (`right` needs no extra `}`),
  // avoiding truncated catch bodies whose assertions lie outside the diff hunk.
  const hasCompleteOrphanCatch =
    text.includes('} catch') && !text.includes('try {') && !right.includes('}');
  const needsAsync = text.includes('await ');
  const tryIndices = hasCompleteOrphanCatch
    ? [...left.flatMap((end, idx) => (end === '}' ? [idx] : [])), -1]
    : [-1];
  for (const object of [true, false]) {
    for (const tryIdx of tryIndices) {
      let s = '';
      for (const [i, end] of left.entries()) {
        if (end === ')') s += '__context(';
        else if (end === ']') s += '[';
        else if (i === tryIdx) s += 'try {';
        else if (object && i === left.length - 1) s += '{';
        else if (left[i - 1] === ')') s += needsAsync ? 'async()=>{' : '()=>{';
        else s += '{';
      }
      prefixes.add(s);
    }
  }
  for (const sfx of suffixes) {
    for (const prefix of prefixes) {
      const candidate = prefix + '\n' + text + sfx + (prefix === '({' ? ')' : '');
      const tree = safeParse(parser, candidate, true);
      if (!tree) continue;
      const valid = !tree.rootNode.hasError;
      tree.delete();
      if (valid) return { source: candidate, prefixLines: prefix.split('\n').length };
    }
  }
}

// When an archived HuggingFace/GitHub patch is truncated mid-test, trim the incomplete
// trailing test block from BOTH sides of that hunk and report any dropped changed lines.
function trimTruncatedTail(hunkLines: Line[]): { kept: Line[]; dropped: Line[] } {
  let cutIdx = -1;
  for (let i = hunkLines.length - 1; i >= 0; i -= 1) {
    const t = hunkLines[i]!.text.trim();
    if (t === '});' || t === '})') {
      cutIdx = i + 1;
      break;
    }
  }
  if (cutIdx > 0 && cutIdx < hunkLines.length) {
    return { kept: hunkLines.slice(0, cutIdx), dropped: hunkLines.slice(cutIdx) };
  }
  return { kept: hunkLines, dropped: [] };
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
      for (const side of ['old', 'new'] as const) {
        const path = side === 'old' ? file.oldPath : file.path;
        if (file.kind !== 'ci' && !isSource(path)) continue;
        const complete = side === 'old' ? file.status === 'removed' : file.status === 'added';
        if (isSource(path))
          parser.setLanguage(
            path.toLowerCase().endsWith('x') || path.toLowerCase().endsWith('.js')
              ? languages.tsx
              : languages.ts,
          );
        for (const [i, h] of file.hunks.entries()) {
          const { kept, dropped } = h.truncated
            ? trimTruncatedTail(h.lines)
            : { kept: h.lines, dropped: [] };
          for (const d of dropped) {
            const lineNo = d[side];
            const otherLineNo = d[side === 'old' ? 'new' : 'old'];
            if (lineNo !== null && otherLineNo === null && d.text.trim()) {
              uncovered.push(path + ':' + lineNo);
            }
          }
          const lines = kept.filter((l) => l[side] !== null);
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
            group: file.path + '#' + i,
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
            let framed: { source: string; prefixLines: number } | undefined;
            if (from === 0 && h.section) {
              const ctx = windowSource(parser, h.section + '\n' + raw);
              if (ctx) {
                framed = {
                  source: ctx.source,
                  prefixLines: ctx.prefixLines + h.section.split('\n').length,
                };
              }
            }
            if (!framed) framed = windowSource(parser, raw);
            if (!framed) return false;
            units.push({
              ...u,
              start: first - framed.prefixLines,
              source: framed.source,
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
