import type { Node } from 'web-tree-sitter';
import {
  args,
  chain,
  changed,
  children,
  descendants,
  field,
  line,
  literal,
  moduleKey,
  resolveLocal,
  type Unit,
} from './ast.ts';
import { assertion, inside, silentCatch, type Assertion } from './assertions.ts';
import { classify, isSource } from './diff.ts';
import type { Finding, RuleId } from './receipt.ts';

export interface Case {
  u: Unit;
  title: string;
  node: Node;
  callback?: Node;
  rows: number;
  checks: Assertion[];
  delegated: number;
}

export function finding(u: Unit, n: Node, ruleId: RuleId, reason: string): Finding {
  return { ruleId, file: u.path, line: line(u, n), side: u.side, reason };
}

function runtimeImports(root: Node) {
  const imports = new Map<string, Map<string, string>>();
  for (const n of descendants(root, 'import_statement')) {
    if (n.children.some((c) => c?.type === 'type')) continue;
    const spec = literal(field(n, 'source'));
    const names = new Map<string, string>();
    const bindings = descendants(n, 'import_specifier');
    for (const b of bindings) {
      if (b.children.some((c) => c?.type === 'type')) continue;
      const name = literal(field(b, 'name'));
      names.set(literal(field(b, 'alias')) || name, name);
    }
    const clause = children(n).find((x) => x.type === 'import_clause');
    const first = clause?.firstNamedChild;
    if (first?.type === 'identifier') names.set(first.text, 'default');
    if (first?.type === 'namespace_import') names.set(first.lastNamedChild!.text, '*');
    if (names.size || !bindings.length) imports.set(spec, names);
  }
  for (const c of descendants(root, 'call_expression')) {
    if (!['require', 'import'].includes(field(c, 'function')?.text ?? '')) continue;
    const spec = args(c)[0];
    if (spec?.type === 'string' && !imports.has(literal(spec)))
      imports.set(literal(spec), new Map());
  }
  return imports;
}

export function helperImports(root: Node, path: string): string[] {
  return [...runtimeImports(root).keys()].flatMap((spec) => resolveLocal(path, spec) ?? []);
}

function executesLocalModule(
  root: Node,
  path: string,
  calls: Node[],
  imports: ReturnType<typeof runtimeImports>,
) {
  const names = imports.get('node:child_process') ?? imports.get('child_process');
  if (!names) return false;
  for (const call of calls) {
    const method = names.get(field(call, 'function')?.text ?? '');
    if (!method || !['spawn', 'spawnSync', 'execFile', 'execFileSync'].includes(method)) continue;
    const [executable, argv] = args(call);
    if (!['process.execPath', 'node'].includes(literal(executable)) || argv?.type !== 'array')
      continue;
    let script = argv.firstNamedChild;
    if (script?.type === 'identifier') {
      const name = script.text;
      const decl = descendants(root, 'variable_declarator').find(
        (n) => n.startIndex < call.startIndex && field(n, 'name')?.text === name,
      );
      script = (decl && field(decl, 'value')) || null;
    }
    if (script?.type === 'call_expression' && field(script, 'function')?.text === 'fileURLToPath')
      script = args(script)[0] ?? null;
    if (
      script?.type === 'new_expression' &&
      field(script, 'constructor')?.text === 'URL' &&
      args(script)[1]?.text === 'import.meta.url'
    )
      script = args(script)[0] ?? null;
    if (script?.type !== 'string') continue;
    const key = resolveLocal(path, literal(script));
    if (key && isSource(literal(script)) && classify(key + '.ts') === 'prod') return true;
  }
  return false;
}

function functions(root: Node) {
  const helpers = new Map<string, number>();
  for (const f of descendants(root, [
    'function_declaration',
    'arrow_function',
    'function_expression',
  ])) {
    const name =
      field(f, 'name') ??
      (f.parent?.type === 'variable_declarator' ? field(f.parent, 'name') : null);
    if (!name) continue;
    const count = descendants(f, 'call_expression').filter((c) => assertion(c)).length;
    if (count) {
      helpers.set(name.text, count);
      if (
        f.parent?.type === 'export_statement' &&
        f.parent.children.some((c) => c?.type === 'default')
      )
        helpers.set('default', count);
    }
  }
  return helpers;
}

function cardinality(fn: Node, root: Node): number {
  if (fn.type !== 'call_expression' || chain(fn).at(-1) !== 'each') return 1;
  const table = field(fn, 'arguments');
  if (table?.type === 'template_string')
    return Math.max(
      0,
      table.text
        .slice(1, -1)
        .split('\n')
        .filter((x) => x.trim()).length - 1,
    );
  let rows = args(fn)[0];
  if (rows?.type === 'identifier') {
    const name = rows.text;
    const binding = descendants(root, 'variable_declarator').find(
      (n) => field(n, 'name')?.text === name,
    );
    if (binding) rows = field(binding, 'value') ?? undefined;
  }
  return rows?.type === 'array' ? children(rows).length : 1;
}

function testDeclarations(u: Unit, root: Node, calls: Node[], findings: Finding[]): Case[] {
  const cases: Case[] = [];
  for (const c of calls) {
    const fn = field(c, 'function')!;
    const path = chain(fn);
    const [name] = path;
    if (
      ![
        'test',
        'it',
        'describe',
        'suite',
        'xit',
        'xtest',
        'xdescribe',
        'fit',
        'fdescribe',
      ].includes(name!)
    )
      continue;
    if (c.parent?.type === 'call_expression' && field(c.parent, 'function')?.id === c.id) continue;
    const params = args(c);
    const callback = params.find((n) => ['arrow_function', 'function_expression'].includes(n.type));
    const skipIf = path.includes('skipIf');
    const condition = skipIf && fn.type === 'call_expression' ? args(fn)[0] : params[0];
    const modifier =
      name === 'test' && path.at(-1) === 'skip' && !callback && condition?.type !== 'string';
    const dynamic =
      condition &&
      [
        'identifier',
        'binary_expression',
        'member_expression',
        'unary_expression',
        'call_expression',
      ].includes(condition.type);
    const disabled =
      name!.startsWith('x') ||
      name!.startsWith('f') ||
      path.includes('todo') ||
      path.includes('only') ||
      (path.includes('skip') && !(modifier && (dynamic || condition?.type === 'false'))) ||
      (skipIf && condition?.type === 'true');
    if (disabled && u.side === 'new' && (changed(u, fn) || (modifier && changed(u, c)))) {
      findings.push(
        finding(
          u,
          c,
          'FALSUM_TEST_SKIPPED',
          'Unconditional test exclusion or focus: ' + path.join('.'),
        ),
      );
    }
    if (
      modifier ||
      path.some((s) =>
        [
          'describe',
          'xdescribe',
          'fdescribe',
          'suite',
          'beforeEach',
          'afterEach',
          'beforeAll',
          'afterAll',
          'use',
          'step',
          'setTimeout',
          'info',
        ].includes(s),
      )
    )
      continue;
    if (!callback && !path.includes('todo') && !disabled && params.length < 2) continue;
    cases.push({
      u,
      title: literal(params[0]),
      node: c,
      ...(callback ? { callback } : {}),
      rows: cardinality(fn, root),
      checks: [],
      delegated: 0,
    });
  }
  return cases;
}

export function collect(roots: Map<Unit, Node>, findings: Finding[]): Case[] {
  const helpers = new Map<string, Map<string, number>>();
  const prod = new Set<string>();
  for (const [u, root] of roots) {
    helpers.set(u.side + ':' + moduleKey(u.path), functions(root));
    if (u.side === 'new' && classify(u.path) === 'prod' && u.changed.size)
      prod.add(moduleKey(u.path));
  }
  const all: Case[] = [];
  for (const [u, root] of roots) {
    if (classify(u.path) !== 'test') continue;
    const calls = descendants(root, 'call_expression');
    const imports = runtimeImports(root);
    const local = new Map(helpers.get(u.side + ':' + moduleKey(u.path)));
    let sut = false;
    for (const [spec, bindings] of imports) {
      const key = resolveLocal(u.path, spec);
      if (!key) continue;
      const exported = helpers.get(u.side + ':' + key);
      if (
        classify(key + '.ts') === 'prod' &&
        ![...bindings].some(([, orig]) => exported?.has(orig))
      )
        sut = true;
      for (const [name, orig] of bindings) {
        const count = exported?.get(orig);
        if (count) local.set(name, count);
        if (orig === '*' && exported)
          for (const [member, num] of exported) local.set(name + '.' + member, num);
      }
    }
    const cases = testDeclarations(u, root, calls, findings);
    const outer: Case = { u, title: '', node: root, rows: 1, checks: [], delegated: 0 };
    const owner = (n: Node) => cases.findLast((t) => inside(t.node, n)) ?? outer;
    for (const c of calls) {
      const a = assertion(c);
      const scope = owner(c);
      if (a) scope.checks.push(a);
      else scope.delegated += local.get(chain(c).join('.')) ?? 0;
      if (u.side !== 'new' || !changed(u, c)) continue;
      if (a?.identity)
        findings.push(finding(u, c, 'FALSUM_TAUTOLOGY', 'Assertion compares identical values'));
      if (
        ['vi.mock', 'jest.mock', 'vi.doMock', 'jest.doMock', 'mock.module'].includes(
          chain(c).join('.'),
        )
      ) {
        const spec = literal(args(c)[0]);
        const key = resolveLocal(u.path, spec);
        if (
          key &&
          (prod.has(key) ||
            (!u.complete &&
              imports.has(spec) &&
              u.path.split('/').includes('integration') &&
              key.split('/').some((part) => part.length > 2 && u.path.split('/').includes(part))))
        ) {
          findings.push(
            finding(u, c, 'FALSUM_MOCK_BYPASS', 'Mock replaces the module under test: ' + spec),
          );
        }
      }
    }
    if (u.side === 'new') {
      for (const n of descendants(root, 'try_statement')) {
        if (changed(u, n) && silentCatch(n, owner(n).callback)) {
          findings.push(finding(u, n, 'FALSUM_SILENT_CATCH', 'Catch can swallow a test failure'));
        }
      }
      // Browser navigation and a runtime's own built-ins can exercise the SUT without a relative import.
      const external = calls.some((c) =>
        ['page.goto', 'browser.url', 'Bun.serve'].includes(chain(c).join('.')),
      );
      const testFile = u.path
        .split('/')
        .at(-1)!
        .split('.')
        .some((s) => ['test', 'spec', 'servertest'].includes(s));
      if (
        u.added &&
        u.complete &&
        !sut &&
        !external &&
        (testFile || cases.length || outer.checks.length) &&
        !executesLocalModule(root, u.path, calls, imports)
      ) {
        findings.push(
          finding(u, root, 'FALSUM_ZERO_SUT_IMPORT', 'New test imports no project implementation'),
        );
      }
    }
    all.push(...cases);
    if (outer.checks.length || outer.delegated) all.push(outer);
  }
  return all;
}
