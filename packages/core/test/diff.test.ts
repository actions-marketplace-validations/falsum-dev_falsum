import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, isSource, parseDiff } from '../src/diff.ts';
import { Utf8ToUtf16IndexTable } from '../src/index.ts';

test('paths, old/new coordinates, no newline, rename and CI', () => {
  const [a, b, c] = parseDiff(
    [
      'diff --git a/old name.ts b/тест — 🚀.test.tsx',
      'rename from old name.ts',
      'rename to тест — 🚀.test.tsx',
      '--- a/old name.ts',
      '+++ b/тест — 🚀.test.tsx',
      '@@ -4,2 +4,3 @@ function hello',
      ' first',
      '-old',
      '+new',
      '+last',
      '\\ No newline at end of file',
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/.github/workflows/ci.yml',
      '@@ -0,0 +1 @@',
      '+name: test',
      'diff --git a/src/a.ts b/src/a.ts',
      'deleted file mode 100644',
      '@@ -1 +0,0 @@',
      '-old',
    ].join('\r\n'),
  );
  assert.deepEqual(
    [a?.oldPath, a?.path, a?.kind, a?.status],
    ['old name.ts', 'тест — 🚀.test.tsx', 'test', 'renamed'],
  );
  assert.deepEqual(
    a?.hunks[0]?.lines.map((l) => [l.old, l.new, l.text]),
    [
      [4, 4, 'first'],
      [5, null, 'old'],
      [null, 5, 'new'],
      [null, 6, 'last'],
    ],
  );
  assert.deepEqual([b?.kind, b?.status, c?.kind, c?.status], ['ci', 'added', 'prod', 'removed']);
});

test('malformed and truncated patches fail closed in strict mode', () => {
  assert.throws(() => parseDiff('garbage'));
  assert.throws(() => parseDiff('diff --git a/a b/a\n@@ -1 +1,2 @@\n-foo\n+bar'));
  assert.throws(() => parseDiff('diff --git a/a b/a\n@@ nonsense'));
});

test('Utf8ToUtf16IndexTable maps multi-byte UTF-8 offsets and rejects non-integers', () => {
  const text = 'a—🚀Жz';
  const table = new Utf8ToUtf16IndexTable(text);
  // a: 1B (utf16 0..1), —: 3B (utf16 1..2), 🚀: 4B (utf16 2..4), Ж: 2B (utf16 4..5), z: 1B (utf16 5..6)
  assert.equal(table.utf8ByteLength, 11);
  assert.equal(table.toUtf16Offset(0), 0);
  assert.equal(table.toUtf16Offset(1), 1);
  assert.equal(table.toUtf16Offset(4), 2);
  assert.equal(table.toUtf16Offset(8), 4);
  assert.equal(table.toUtf16Offset(10), 5);
  assert.equal(table.toUtf16Offset(11), 6);
  assert.equal(text.slice(table.toUtf16Offset(4), table.toUtf16Offset(8)), '🚀');
  assert.throws(() => table.toUtf16Offset(-1), RangeError);
  assert.throws(() => table.toUtf16Offset(12), RangeError);
  assert.throws(() => table.toUtf16Offset(Number.NaN), RangeError);
  assert.throws(() => table.toUtf16Offset(1.5), RangeError);
});

test('case-insensitive source extensions and .npmrc / bunfig CI classification', () => {
  assert.equal(isSource('src/App.TSX'), true);
  assert.equal(isSource('src/util.MJS'), true);
  assert.equal(isSource('types/node-prefix.d.ts'), false);
  assert.equal(isSource('types/ambient.d.mts'), false);
  assert.equal(isSource('types/ambient.d.cts'), false);
  assert.equal(classify('.npmrc'), 'ci');
  assert.equal(classify('.yarnrc.yml'), 'ci');
  assert.equal(classify('bunfig.toml'), 'ci');
});
