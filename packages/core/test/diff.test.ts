import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDiff } from '../src/diff.ts';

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
