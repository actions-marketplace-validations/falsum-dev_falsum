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
