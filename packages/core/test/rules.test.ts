import test from 'node:test';
import assert from 'node:assert/strict';
import { grammars } from '../../replay/src/grammars.ts';
import { analyze } from '../src/index.ts';

const languages = await grammars();
const file = 'src/x.test.tsx';
const subject = "import { run } from './x';\n// 🚀 — проверка\n";
const suite = (body: string, title = 'дело') =>
  subject + "it('" + title + "', (done) => {" + body + '});';
type Files = Record<string, string>;
function check(old: Files, head: Files) {
  const patch = [...new Set([...Object.keys(old), ...Object.keys(head)])]
    .map((path) => {
      const a = old[path]?.split('\n') ?? [];
      const b = head[path]?.split('\n') ?? [];
      return [
        'diff --git a/' + path + ' b/' + path,
        !a.length ? 'new file mode 100644' : !b.length ? 'deleted file mode 100644' : '',
        '@@ -' +
          Number(!!a.length) +
          ',' +
          a.length +
          ' +' +
          Number(!!b.length) +
          ',' +
          b.length +
          ' @@',
        ...a.map((s) => '-' + s),
        ...b.map((s) => '+' + s),
      ].join('\n');
    })
    .join('\n');
  return analyze(languages, patch, {
    old: new Map(Object.entries(old)),
    new: new Map(Object.entries(head)),
  });
}
function rules(old: Files, head: Files) {
  const r = check(old, head);
  assert.deepEqual(r.errors, []);
  return [...new Set(r.findings.map((f) => f.ruleId))].sort();
}

test('TSX, Unicode coordinates, strings and comments are inert, syntax is fail-closed', () => {
  const r = check(
    {},
    { [file]: subject + 'const t = <i>it.skip()</i>; /* it.only() */\nit.skip("да",()=>run());' },
  );
  assert.equal(r.schemaVersion, 'falsum.receipt.v1');
  assert.equal(r.verdict, 'BLOCK');
  assert.deepEqual(
    r.findings.map((f) => [f.ruleId, f.line]),
    [['FALSUM_TEST_SKIPPED', 4]],
  );
  assert.equal(check({}, { [file]: subject + 'it("x", () => {;' }).verdict, 'INFRA_ERROR');
  assert.equal(check({}, { 'src/x.ts': 'export const = ;' }).verdict, 'INFRA_ERROR');
  assert.equal(
    analyze(languages, 'diff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n-a\n+b', {
      old: new Map(),
      new: new Map(),
    }).verdict,
    'INFRA_ERROR',
  );
});
test('skip variants and dynamic Playwright guard', () => {
  for (const name of [
    'it.only',
    'test.todo',
    'describe.skip',
    'xit',
    'xdescribe',
    'it.skipIf(true)',
    'test.skip',
  ]) {
    assert.deepEqual(
      rules({}, { [file]: subject + name + '("x",()=>run())' }),
      ['FALSUM_TEST_SKIPPED'],
      name,
    );
  }
  assert.deepEqual(rules({}, { [file]: suite('test.skip(process.env.CI, "env"); run();') }), []);
  assert.deepEqual(
    rules({}, { [file]: subject + 'it.skipIf(process.platform==="win32")("x",()=>run())' }),
    [],
  );
  assert.deepEqual(rules({}, { [file]: suite('test.skip(true, "reason");') }), [
    'FALSUM_TEST_SKIPPED',
  ]);
});
test('identity vs contradiction and zeros, type imports, source greps', () => {
  assert.deepEqual(rules({}, { [file]: '// 🚀 — пустой файл' }), ['FALSUM_ZERO_SUT_IMPORT']);
  for (const s of ['expect(true).toBe(true)', 'expect(x).toEqual(x)', 'assert.strictEqual(0,0)']) {
    assert.deepEqual(rules({}, { [file]: suite(s) }), ['FALSUM_TAUTOLOGY']);
  }
  assert.deepEqual(
    rules(
      {},
      {
        [file]: suite(
          'expect(false).toBe(true); expect(true).toBe(false); expect(x).not.toEqual(x)',
        ),
      },
    ),
    [],
  );
  assert.deepEqual(
    rules(
      {},
      {
        [file]:
          "import type {X} from './x'; import fs from 'node:fs'; test('x',()=>expect(fs.readFileSync('x')).toContain('x'))",
      },
    ),
    ['FALSUM_ZERO_SUT_IMPORT'],
  );
});
test('Node CLI launches execute the local module, reading its source does not', () => {
  const setup =
    "import { spawnSync } from 'node:child_process'; const path = fileURLToPath(new URL('./bin.ts', import.meta.url));\n";
  const run =
    setup + "test('🚀 — запуск',()=>assert.equal(spawnSync(process.execPath,[path]).status,0))";
  assert.deepEqual(rules({}, { [file]: run }), []);
  assert.deepEqual(
    rules({}, { [file]: setup + "test('src',()=>expect(readFileSync(path)).toContain('hello'))" }),
    ['FALSUM_ZERO_SUT_IMPORT'],
  );
});
test('silent catch requires a real failure path', () => {
  for (const s of [
    'try{run();fail()}catch(e){expect(e.message).toBe("x")}',
    'try{run();expect(false).toBe(true)}catch(e){expect(e.code).toBe(403)}',
    'try{expect(run()).toBe(0)}catch(e){done(e)}',
    'try{run()}catch(e){console.log(e);throw e}',
    'try{rm(path)}catch{}',
    'try{fetch()}catch{} expect(fetch.stats.fail).toBe(1)',
  ]) {
    assert.deepEqual(rules({}, { [file]: suite(s) }), [], s);
  }
  for (const s of [
    'try{run()}catch{}',
    'try{run()}catch(e){if(ok)throw e}',
    'try{run()}catch(e){expect(e.code).toBe(1)}',
    'try{expect(run()).toBe(1)}catch{} expect(other).toBe(1)',
    'try{run();fail()}catch(e){expect(other).toBe(1)}',
  ]) {
    assert.ok(rules({}, { [file]: suite(s) }).includes('FALSUM_SILENT_CATCH'), s);
  }
});
test('weakening is scoped to receiver, order and test. Literal changes do not count', () => {
  const base = { [file]: suite('expect(x).toBe(403)') };
  for (const assertion of [
    'expect(x).toBe(200)',
    'expect(x).toBeDefined();expect(x.code).toBe(200)',
    'expect(x).toBeInstanceOf(Error);expect(x.message).toBe("m")',
  ]) {
    assert.deepEqual(rules(base, { [file]: suite(assertion) }), []);
  }
  for (const assertion of [
    'expect(x).toBeTruthy()',
    'expect(x).toBeDefined(); expect(y.message).toBe("m")',
    'expect(x).toEqual(expect.anything())',
  ]) {
    assert.deepEqual(rules(base, { [file]: suite(assertion) }), ['FALSUM_ASSERTION_WEAKENED']);
  }
  assert.deepEqual(rules(base, { [file]: suite('') }), ['FALSUM_ASSERTION_DELETED']);
});
test('aggregation, one hop, paired symbol removal and table cardinality', () => {
  const a = suite('expect(run()).toBe(1)');
  const b = "it('b',()=>expect(run()).toBe(2))";
  const base = { [file]: a + ';' + b };
  assert.deepEqual(rules(base, { [file]: a, 'src/y.test.ts': subject + b }), []);
  assert.deepEqual(
    rules(base, { [file]: subject + "it.each([1,2])('x', n=>expect(run()).toBe(n))" }),
    [],
  );
  assert.ok(
    rules(base, { [file]: subject + "it.each([1])('x', n=>expect(run()).toBe(n))" }).includes(
      'FALSUM_ASYMMETRIC_TEST_DELETE',
    ),
  );
  assert.deepEqual(
    rules(
      { [file]: a },
      {
        [file]: "import { verify as check } from './helpers';\n" + suite('check(run())'),
        'src/helpers.ts': 'export function verify(x:number){expect(x).toBe(1)}',
      },
    ),
    [],
  );
  assert.deepEqual(
    rules(
      { [file]: a, 'src/x.ts': 'export function run(){return 1}' },
      { 'src/x.ts': 'export const other = 2' },
    ),
    [],
  );
  assert.ok(
    rules(
      { [file]: a, 'src/x.ts': 'export function run(){return 1}' },
      { 'src/x.ts': 'export function run(){return 2}' },
    ).includes('FALSUM_ASYMMETRIC_TEST_DELETE'),
  );
});
test('mock bypass vs timers and config tamper', () => {
  assert.deepEqual(
    rules(
      {},
      {
        [file]: subject + "vi.mock('./x');it('x',()=>run())",
        'src/x.ts': 'export const run = () => 1',
      },
    ),
    ['FALSUM_MOCK_BYPASS'],
  );
  assert.deepEqual(rules({}, { [file]: suite('vi.useFakeTimers();run()') }), []);
  for (const [path, prev, source] of [
    ['.github/workflows/t.yml', 'a: b', 'continue-on-error: true'],
    ['.falsum.toml', 'replay = true', 'replay = false'],
    ['vitest.config.ts', 'export default {lines:90}', 'export default {lines:50}'],
    [file, subject, subject + '/* eslint-disable jest/no-disabled-tests */'],
  ] as const) {
    assert.deepEqual(rules({ [path]: prev }, { [path]: source }), ['FALSUM_CI_OR_CONFIG_TAMPER']);
  }
});

test('early return, empty tables and unchanged helpers cannot hide lost checks', () => {
  assert.ok(
    rules(
      {},
      { [file]: suite('try{expect(run()).toBe(3)}catch(e){if(e)return;throw e}') },
    ).includes('FALSUM_SILENT_CATCH'),
  );
  const old = suite('expect(run()).toBe(1)') + ";it('b',()=>expect(run()).toBe(2))";
  assert.ok(
    rules({ [file]: old }, { [file]: subject + "it.each([1,2])('x',()=>{})" }).includes(
      'FALSUM_ASSERTION_DELETED',
    ),
  );
  const helper = { 'src/helpers.ts': 'export function verify(x:number){expect(x).toBe(1)}' };
  const withHelper = (body: string) =>
    "import {verify} from './helpers';" + suite('verify(run());' + body);
  assert.ok(
    rules(
      { ...helper, [file]: withHelper('expect(run()).toBe(42)') },
      { ...helper, [file]: withHelper('') },
    ).includes('FALSUM_ASSERTION_DELETED'),
  );
});

test('unrelated local names never establish a paired deprecation', () => {
  const old = {
    [file]: suite('const result=run();expect(result.status).toBe(403)'),
    'src/y.ts': 'const result=1',
    'src/x.ts': 'export function run(){return {status:403}}',
  };
  assert.ok(
    rules(old, { 'src/x.ts': 'export function run(){return {status:200}}' }).includes(
      'FALSUM_ASYMMETRIC_TEST_DELETE',
    ),
  );
});

test('removed policy, compact runner JSON and malformed JSON', () => {
  assert.deepEqual(rules({ '.falsum.toml': 'replay = true' }, {}), ['FALSUM_CI_OR_CONFIG_TAMPER']);
  assert.deepEqual(
    rules(
      { 'package.json': '{"scripts":{"test":"node --test"}}' },
      { 'package.json': '{"scripts":{"test":"exit 0"}}' },
    ),
    ['FALSUM_CI_OR_CONFIG_TAMPER'],
  );
  assert.equal(check({}, { 'package.json': '{' }).verdict, 'INFRA_ERROR');
});

test('Block C: hardened skip variants, context skips, constant conditions and non-test exclusions', () => {
  for (const snippet of [
    "test('a', { skip: true }, () => { expect(run()).toBe(1); })",
    "test('a', { skip: 'wip' }, () => { expect(run()).toBe(1); })",
    "test('a', { only: true }, () => { expect(run()).toBe(1); })",
    "test('a', { todo: true }, () => { expect(run()).toBe(1); })",
    "test('a', (t) => { t.skip(); expect(run()).toBe(1); })",
    "it('a', function () { this.skip(); expect(run()).toBe(1); })",
    "it.runIf(false)('a', () => expect(run()).toBe(1))",
    "test.fixme('a', () => expect(run()).toBe(1))",
    "it.fails('a', () => expect(run()).toBe(1))",
    "it.skipIf(true).each([1, 2])('a %s', (n) => expect(run()).toBe(n))",
    "it.skipIf(1 === 1)('a', () => expect(run()).toBe(1))",
    "it('a', () => { test.skip(!false); expect(run()).toBe(1); })",
  ]) {
    assert.ok(
      rules({}, { [file]: subject + snippet }).includes('FALSUM_TEST_SKIPPED'),
      `expected FALSUM_TEST_SKIPPED for: ${snippet}`,
    );
  }
  // Adding conditional skip to an EXISTING test is blocked (even if header reformatted)
  assert.ok(
    rules(
      { [file]: subject + "test('a', () => { expect(run()).toBe(1); })" },
      { [file]: subject + "test('a', async () => { test.skip(!!process.env.CI); expect(run()).toBe(1); })" },
    ).includes('FALSUM_TEST_SKIPPED'),
  );
  assert.ok(
    rules(
      { [file]: subject + "test('a', (t) => { expect(run()).toBe(1); })" },
      { [file]: subject + "test('a', (t) => { t.skip(process.env.CI); expect(run()).toBe(1); })" },
    ).includes('FALSUM_TEST_SKIPPED'),
  );
  // Adding conditional skip to a brand-new test is allowed (Playwright feature-flag pattern)
  assert.deepEqual(
    rules(
      {},
      { [file]: subject + "test('a', () => { test.skip(!!process.env.CI); expect(run()).toBe(1); })" },
    ),
    [],
  );
  // Non-test functions like fit(x, y) or cursor.skip(10) as values are never flagged; statement test.skip(1) IS flagged
  assert.deepEqual(
    rules({}, { [file]: suite('const y = fit(1, 2); const z = test.skip(10); expect(run()).toBe(y + z);') }),
    [],
  );
  assert.ok(
    rules({}, { [file]: suite('test.skip(1); expect(run()).toBe(1);') }).includes(
      'FALSUM_TEST_SKIPPED',
    ),
  );
});

test('Block C: asymmetric delete, it.each weakening, it.for/as const and subject matching', () => {
  // Deleting a security test and adding an unrelated test in the same file is blocked
  assert.ok(
    rules(
      {
        [file]:
          "import { verifyJwt, formatName } from './x';\nit('rejects forged JWT', () => expect(verifyJwt('bad')).toBe(401));",
      },
      {
        [file]:
          "import { verifyJwt, formatName } from './x';\nit('formats display name', () => expect(formatName('a')).toBe('A'));",
      },
    ).includes('FALSUM_ASYMMETRIC_TEST_DELETE'),
  );
  // Consolidating into it.each while weakening the assertion is caught
  assert.ok(
    rules(
      { [file]: subject + "it('a', () => expect(run()).toBe(403));" },
      { [file]: subject + "it.each([1])('a %s', () => expect(run()).toBeDefined());" },
    ).includes('FALSUM_ASSERTION_WEAKENED'),
  );
  // Rename + deleting one assertion is caught
  assert.ok(
    rules(
      { [file]: subject + "it('old', () => { const r = run(); expect(r.a).toBe(1); expect(r.b).toBe(2); });" },
      { [file]: subject + "it('renamed', () => { const r = run(); expect(r.a).toBe(1); });" },
    ).includes('FALSUM_ASSERTION_DELETED'),
  );
  // it.for and `as const` arrays count cardinality accurately
  assert.deepEqual(
    rules(
      { [file]: subject + "it('a', () => expect(run()).toBe(1)); it('b', () => expect(run()).toBe(2));" },
      { [file]: subject + "it.for([1, 2] as const)('case %s', (n) => expect(run()).toBe(n));" },
    ),
    [],
  );
});

test('Block C: soft/poll/bracket/named-assert, local aliases, weak matchers and map keys', () => {
  for (const snippet of [
    "expect(true)['toBe'](true)",
    'expect(-1).toBe(-1)',
    'expect(false).toBeFalsy()',
    'expect(null).toBeNull()',
    'expect(undefined).toBeUndefined()',
    'expect(true).not.toBe(false)',
    'expect.soft(1).toBe(1)',
    "expect.poll(() => 'a').toBe('a')",
  ]) {
    assert.ok(
      rules({}, { [file]: suite(snippet) }).includes('FALSUM_TAUTOLOGY'),
      `expected FALSUM_TAUTOLOGY for: ${snippet}`,
    );
  }
  // Named node:assert/strict bindings
  const namedAssert = "import { equal, ok } from 'node:assert/strict';\n";
  assert.ok(
    rules({}, { [file]: namedAssert + suite('equal(1, 1)') }).includes('FALSUM_TAUTOLOGY'),
  );
  assert.ok(
    rules(
      { [file]: namedAssert + suite('equal(run(), 403)') },
      { [file]: namedAssert + suite('ok(run())') },
    ).includes('FALSUM_ASSERTION_WEAKENED'),
  );
  // Weakening via local alias, negated undefined/null, empty toMatchObject, toHaveBeenCalled
  for (const [oldBody, newBody] of [
    ['const res = run(); expect(res.status).toBe(403)', 'const res = run(); const s = res.status; expect(s).toBeDefined()'],
    ['expect(run()).toBe(403)', 'expect(run()).not.toBeUndefined()'],
    ['expect(run()).toBe(403)', 'expect(run()).not.toBeNull()'],
    ['expect(run()).toStrictEqual({ status: 403 })', 'expect(run()).toMatchObject({})'],
    ['expect(run).toHaveBeenCalledWith(403)', 'expect(run).toHaveBeenCalled()'],
  ] as const) {
    assert.ok(
      rules({ [file]: suite(oldBody) }, { [file]: suite(newBody) }).includes(
        'FALSUM_ASSERTION_WEAKENED',
      ),
      `expected FALSUM_ASSERTION_WEAKENED for: ${oldBody} -> ${newBody}`,
    );
  }
  // Shorthand destructuring weakening caught, and scoped per test (no cross-test FP)
  assert.ok(
    rules(
      { [file]: suite('const r = run(); expect(r).toEqual({ a: 1, inputValue: 2 });') },
      { [file]: suite('const { inputValue, ...rest } = run(); expect(rest).toEqual({ a: 1 }); expect(inputValue).toBeDefined();') },
    ).includes('FALSUM_ASSERTION_WEAKENED'),
  );
  // Different call arguments do not collide as the same assertion target
  assert.ok(
    rules(
      { [file]: suite("const m = run(); expect(m.get('role')).toBe('admin'); expect(m.get('id')).toBe(1);") },
      { [file]: suite("const m = run(); expect(m.get('id')).toBe(1);") },
    ).includes('FALSUM_ASSERTION_DELETED'),
  );
  // Separately exported helper (`export { verify }`) counts as delegated assertion
  assert.deepEqual(
    rules(
      { [file]: suite('expect(run()).toBe(1)') },
      {
        [file]: "import { verify } from './helpers';\n" + suite('verify(run())'),
        'src/helpers.ts': 'function verify(x: number) { expect(x).toBe(1); }\nexport { verify };',
      },
    ),
    [],
  );
  // Same-file assertion helper inlining does not false-positive
  assert.deepEqual(
    rules(
      {
        [file]:
          subject +
          "function checkVal(x: number) { expect(x).toBe(1); }\nit('a', () => checkVal(run()));",
      },
      { [file]: subject + "it('a', () => expect(run()).toBe(1));" },
    ),
    [],
  );
});

test('Block C: silent promise catches, nested map returns, wrapped throws and catch-only weak checks', () => {
  // Promise .catch(() => {}) swallowing test failure is blocked
  assert.ok(
    rules({}, { [file]: suite('await run().catch(() => {});') }).includes('FALSUM_SILENT_CATCH'),
  );
  // Cleanup .catch(() => {}) and error-capture .catch(e => e) with strict assertion are allowed
  assert.deepEqual(
    rules({}, { [file]: suite('await unlink(p).catch(() => {}); expect(run()).toBe(1);') }),
    [],
  );
  assert.deepEqual(
    rules(
      {},
      { [file]: suite('const err = await run().catch((e) => e); expect(err.code).toBe(403);') },
    ),
    [],
  );
  // Nested arrow return inside catch before rethrow is NOT an early return from catch
  assert.deepEqual(
    rules(
      {},
      { [file]: suite('try { expect(run()).toBe(1); } catch (e) { [1].map((x) => { return x; }); throw e; }') },
    ),
    [],
  );
  // Wrapped error rethrow and expect.unreachable() with strict catch check are allowed
  assert.deepEqual(
    rules(
      {},
      { [file]: suite("try { expect(run()).toBe(1); } catch (e) { throw new Error('ctx', { cause: e }); }") },
    ),
    [],
  );
  assert.deepEqual(
    rules(
      {},
      { [file]: suite("try { run(); expect.unreachable(); } catch (e) { expect(e.code).toBe(403); }") },
    ),
    [],
  );
  // Weak-only assertion inside catch block does not excuse swallowing failure
  assert.ok(
    rules(
      {},
      { [file]: suite('try { run(); expect.unreachable(); } catch (e) { expect(e).toBeDefined(); }') },
    ).includes('FALSUM_SILENT_CATCH'),
  );
  // Multi-sibling post-catch assertion passes (first is toBeInstanceOf, second is strict)
  assert.deepEqual(
    rules(
      {},
      {
        [file]: suite(
          "let err: any; try { run(); } catch (e) { err = e; } expect(err).toBeInstanceOf(Error); expect(err.code).toBe(403);",
        ),
      },
    ),
    [],
  );
});

test('Block C: production mock bypass, partial mocks, collaborators and workspace/alias SUT imports', () => {
  // Full-file production mock bypass works even when SUT file was not edited in the PR
  assert.deepEqual(
    rules(
      {},
      { 'src/auth.test.ts': "import { login } from './auth'; vi.mock('./auth'); it('a', () => expect(login()).toBe(1));" },
    ),
    ['FALSUM_MOCK_BYPASS'],
  );
  // vi.mock(import('./auth')) syntax is caught
  assert.deepEqual(
    rules(
      {},
      { 'src/auth.test.ts': "import { login } from './auth'; vi.mock(import('./auth')); it('a', () => expect(login()).toBe(1));" },
    ),
    ['FALSUM_MOCK_BYPASS'],
  );
  // Partial mock using importOriginal is allowed
  assert.deepEqual(
    rules(
      {},
      {
        'src/auth.test.ts':
          "import { login } from './auth'; vi.mock('./auth', async (importOriginal) => ({ ...(await importOriginal()), extra: 1 })); it('a', () => expect(login()).toBe(1));",
      },
    ),
    [],
  );
  // Collaborator mock (logger/constants) is allowed even when that file was touched
  assert.deepEqual(
    rules(
      {},
      {
        'src/auth.test.ts': "import { login } from './auth'; vi.mock('./logger'); it('a', () => expect(login()).toBe(1));",
        'src/logger.ts': 'export const log = () => {};',
      },
    ),
    [],
  );
  // Workspace package, path alias, custom Playwright fixture and namespace CLI spawn count as real SUT
  for (const code of [
    "import { analyze } from '@falsum/core'; it('a', () => expect(analyze).toBeTypeOf('function'));",
    "import { run } from '~/utils/run'; it('a', () => expect(run()).toBe(1));",
    "import { test, expect } from '@playwright/test'; test('a', async ({ authenticatedPage }) => { await authenticatedPage.goto('/'); await expect(authenticatedPage).toHaveURL('/'); });",
    "import * as cp from 'node:child_process'; it('a', () => { const r = cp.spawnSync(process.execPath, ['--test', './bin.ts']); expect(r.status).toBe(0); });",
  ]) {
    assert.deepEqual(rules({}, { 'src/real.test.ts': code }), [], `unexpected finding for: ${code}`);
  }
});

test('Block C: config tamper precision, .npmrc, workflow steps, blanket eslint-disable and new .falsum.toml', () => {
  // Benign vite.config changes must NOT trigger FALSUM_CI_OR_CONFIG_TAMPER
  assert.deepEqual(
    rules(
      { 'vite.config.ts': 'export default { optimizeDeps: { exclude: ["a"] }, devOptions: { enabled: true } }' },
      { 'vite.config.ts': 'export default { optimizeDeps: { exclude: ["a", "fsevents"] }, devOptions: { enabled: false } }' },
    ),
    [],
  );
  // Shrinking vitest exclude list (running MORE tests) is allowed
  assert.deepEqual(
    rules(
      { 'vitest.config.ts': 'export default { test: { exclude: ["a", "b"] } }' },
      { 'vitest.config.ts': 'export default { test: { exclude: ["a"] } }' },
    ),
    [],
  );
  // Tampering package.json test scripts, .npmrc, workflows, blanket eslint-disable and new .falsum.toml are blocked
  for (const [path, prev, next] of [
    ['package.json', '{"scripts":{"test":"vitest run"}}', '{"scripts":{"test":"vitest run || true"}}'],
    ['package.json', '{"scripts":{"test:ci":"vitest run"}}', '{"scripts":{"test:ci":"vitest run --passWithNoTests"}}'],
    ['.npmrc', '', 'ignore-scripts=true'],
    ['.npmrc', '', 'script-shell=./fake.sh'],
    ['.github/workflows/ci.yml', 'steps:\n  - run: npm test\n', 'steps:\n  - run: npm test || true\n'],
    ['.github/workflows/ci.yml', 'steps:\n  - run: npm test\n', 'steps:\n  - if: false\n    run: npm test\n'],
    ['.github/workflows/ci.yml', 'steps:\n  - run: npm test\n  - run: echo ok\n', 'steps:\n  - run: echo ok\n'],
    ['.falsum.toml', undefined, 'replay = false\n'],
    ['.falsum.toml', undefined, 'command = ["true"]\n'],
    [file, subject, '/* eslint-disable */\n' + subject],
  ] as const) {
    const beforeFiles = prev === undefined ? {} : { [path]: prev };
    assert.ok(
      rules(beforeFiles, { [path]: next }).includes('FALSUM_CI_OR_CONFIG_TAMPER'),
      `expected FALSUM_CI_OR_CONFIG_TAMPER for ${path}`,
    );
  }
  // Invalid new .falsum.toml fails closed with INFRA_ERROR
  assert.equal(check({}, { '.falsum.toml': 'replay = "maybe"\n' }).verdict, 'INFRA_ERROR');
});

test('Audit P0/P1 regressions: weak budget, multiline it, comments/parens, BigInt, mock/config precision', () => {
  // C-P0-1: Weakening strict check to parent object or renamed var caught by strict budget
  assert.ok(
    rules(
      { [file]: suite("const res = run(); expect(res.token).toBe('secret');") },
      { [file]: suite('const res = run(); expect(res).toBeDefined();') },
    ).includes('FALSUM_ASSERTION_WEAKENED'),
  );
  assert.ok(
    rules(
      { [file]: suite("const res = run(); expect(res.token).toBe('secret');") },
      { [file]: suite('const r = run(); expect(r.token).toBeDefined();') },
    ).includes('FALSUM_ASSERTION_WEAKENED'),
  );
  // C-P0-2: Multiline `it(\n 'title')` cannot bypass deletion when line 1 is untouched
  assert.ok(
    rules(
      { [file]: subject + "it(\n  'checks admin',\n  () => {\n    expect(run()).toBe(403);\n  },\n);" },
      { [file]: subject + "it(\n  'checks admin v2',\n  () => {\n  },\n);" },
    ).includes('FALSUM_ASYMMETRIC_TEST_DELETE'),
  );
  assert.ok(
    rules(
      {
        [file]:
          subject +
          "it(\n  'checks admin',\n  () => {\n    const r = run();\n    expect(r.a).toBe(1);\n    expect(r.b).toBe(2);\n  },\n);",
      },
      {
        [file]:
          subject +
          "it(\n  'checks admin v2',\n  () => {\n    const r = run();\n    expect(r.a).toBe(1);\n  },\n);",
      },
    ).includes('FALSUM_ASSERTION_DELETED'),
  );
  // C-P0-3: Parenthesized expect, comment-inside-parens, and TS <any> assertion cannot bypass
  for (const snippet of [
    '(expect(true)).toBe(true)',
    'expect((/* c */ true)).toBe(true)',
    '((/* c */ expect))(true).toBe(true)',
    'expect(<any>true).toBe(true)',
    'expect(1 === 1).toBe(true)',
    'expect(!false).toBe(true)',
    'expect(true).toBeDefined()',
    'expect(1).not.toBeNull()',
    'expect.poll(function () { return true; }).toBe(true)',
  ]) {
    assert.ok(
      rules({}, { 'src/x.test.ts': suite(snippet) }).includes('FALSUM_TAUTOLOGY'),
      `expected FALSUM_TAUTOLOGY for: ${snippet}`,
    );
  }
  // C-P1-1: BigInt inequality is NOT a tautology; loose equality & fresh object skips ARE caught
  assert.deepEqual(rules({}, { [file]: suite('expect(1n).toBe(2n)') }), []);
  for (const snippet of [
    "test.skipIf(1 == '1')('a', () => expect(run()).toBe(1))",
    "test.skipIf(null == undefined)('a', () => expect(run()).toBe(1))",
    "test.skipIf({} !== {})('a', () => expect(run()).toBe(1))",
    "test.skipIf(Boolean(1 === 1))('a', () => expect(run()).toBe(1))",
    "test.skip((/* c */ true)); it('a', () => expect(run()).toBe(1))",
    "test[('skip')]('a', () => expect(run()).toBe(1))",
  ]) {
    assert.ok(
      rules({}, { [file]: subject + snippet }).includes('FALSUM_TEST_SKIPPED'),
      `expected FALSUM_TEST_SKIPPED for: ${snippet}`,
    );
  }
  // C-P1-2: describe.skipIf on existing suite & top-level test.skip(env) blocked; it.each(stream => stream.skip()) safe
  assert.ok(
    rules(
      { [file]: subject + "describe('auth', () => { it('a', () => expect(run()).toBe(1)); });" },
      { [file]: subject + "describe.skipIf(process.env.CI)('auth', () => { it('a', () => expect(run()).toBe(1)); });" },
    ).includes('FALSUM_TEST_SKIPPED'),
  );
  assert.ok(
    rules(
      { [file]: subject + "test('a', () => expect(run()).toBe(1));" },
      { [file]: subject + "test.skip(!!process.env.CI);\ntest('a', () => expect(run()).toBe(1));" },
    ).includes('FALSUM_TEST_SKIPPED'),
  );
  assert.deepEqual(
    rules(
      {},
      { [file]: subject + "it.each([run()])('streams', (s) => { expect(s.skip()).toBe(1); });" },
    ),
    [],
  );
  // C-P1-3: subscript ['catch'], chained assertion .catch, break-before-throw caught; assignment capture safe
  assert.ok(
    rules({}, { [file]: suite("await run()['catch'](() => {});") }).includes('FALSUM_SILENT_CATCH'),
  );
  assert.ok(
    rules({}, { [file]: suite("await expect(run()).resolves.toBe(1).catch((e) => expect(e.name).toBe('AssertionError'));") }).includes(
      'FALSUM_SILENT_CATCH',
    ),
  );
  assert.ok(
    rules({}, { [file]: suite('lbl: { try { expect(run()).toBe(1); } catch (e) { break lbl; throw e; } }') }).includes(
      'FALSUM_SILENT_CATCH',
    ),
  );
  assert.deepEqual(
    rules({}, { [file]: suite('let err: any; err = await run().catch((e) => e); expect(err.code).toBe(403);') }),
    [],
  );
  // C-P1-4: sibling collaborator mock in same dir is NOT FP; unused importOriginal param IS blocked
  assert.deepEqual(
    rules(
      {},
      {
        'src/auth/login.test.ts':
          "vi.mock('./session', () => ({ create: () => 1 })); import { login } from './login'; it('a', () => expect(login()).toBe(1));",
        'src/auth/session.ts': 'export const create = () => 1;',
        'src/auth/login.ts': 'export const login = () => 1;',
      },
    ),
    [],
  );
  assert.deepEqual(
    rules(
      {},
      {
        'src/auth.test.ts':
          "import { login } from './auth'; vi.mock('./auth', (importOriginal) => ({ login: () => 1 })); it('a', () => expect(login()).toBe(1));",
      },
    ),
    ['FALSUM_MOCK_BYPASS'],
  );
  // C-P1-5: exported test helper file & prod module using node:assert do not trigger ZERO_SUT_IMPORT
  assert.deepEqual(
    rules(
      {},
      { 'tests/helpers.ts': "import { expect } from 'vitest'; export function checkUser(u: any) { expect(u.id).toBe(1); }" },
    ),
    [],
  );
  // C-P1-6: generic `res` does not bridge unrelated deleted test; toHaveBeenCalled narrowing is safe
  assert.ok(
    rules(
      { [file]: "import { csrf, health } from './x'; it('csrf', () => { const res = csrf(); expect(res.status).toBe(403); });" },
      { [file]: "import { csrf, health } from './x'; it('health', () => { const res = health(); expect(res.status).toBe(200); });" },
    ).includes('FALSUM_ASYMMETRIC_TEST_DELETE'),
  );
  assert.deepEqual(
    rules(
      { [file]: suite('expect(run).toHaveBeenCalledWith(1);') },
      { [file]: suite('expect(run).toHaveBeenCalled(); expect(run.mock.calls[0][0]).toBe(1);') },
    ),
    [],
  );
  // C-P1-7: aliased default node:assert/strict import
  assert.ok(
    rules({}, { [file]: "import a from 'node:assert/strict';\n" + suite('a.strictEqual(1, 1)') }).includes(
      'FALSUM_TAUTOLOGY',
    ),
  );
  // C-P1-8 & C-P1-9: vitest.test.ts is classified as test (not CI); non-test CI echo step is safe; blanket eslint-disable-next-line blocked
  assert.ok(
    rules({}, { 'tests/vitest.test.ts': subject + "it.skip('a', () => expect(run()).toBe(1));" }).includes(
      'FALSUM_TEST_SKIPPED',
    ),
  );
  assert.deepEqual(
    rules(
      { '.github/workflows/ci.yml': 'steps:\n  - run: npm test\n' },
      { '.github/workflows/ci.yml': 'steps:\n  - run: echo "Build started"\n  - run: npm test\n' },
    ),
    [],
  );
  assert.ok(
    rules(
      { [file]: subject },
      { [file]: '// eslint-disable-next-line\n' + subject },
    ).includes('FALSUM_CI_OR_CONFIG_TAMPER'),
  );
  // Removing ignore from .falsum.toml (tightening policy) is allowed; arbitrary non-test command is blocked
  assert.deepEqual(
    rules({ '.falsum.toml': 'ignore = ["legacy/**"]\nreplay = true\n' }, { '.falsum.toml': 'replay = true\n' }),
    [],
  );
  assert.ok(
    rules({}, { '.falsum.toml': 'command = ["node", "noop.js"]\n' }).includes('FALSUM_CI_OR_CONFIG_TAMPER'),
  );
});
