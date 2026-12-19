import type { Node } from 'web-tree-sitter';
import {
  args,
  chain,
  changed,
  children,
  descendants,
  field,
  isTestFrameworkOrStdlib,
  line,
  literal,
  moduleKey,
  resolveLocal,
  unwrap,
  type Unit,
} from './ast.ts';
import {
  assertion,
  evalConstBool,
  inside,
  silentCatch,
  silentPromiseCatch,
  type Assertion,
} from './assertions.ts';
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
  hasDynamicSkip: boolean;
}

const COLLABORATOR_MODULES = new Set([
  'logger',
  'logging',
  'pino',
  'winston',
  'constants',
  'consts',
  'env',
  'clock',
  'time',
  'date',
  'timers',
  'uuid',
  'random',
  'i18n',
]);

const GENERIC_TEST_TOKENS = new Set([
  'test',
  'tests',
  'spec',
  'specs',
  'servertest',
  'integration',
  'unit',
  'e2e',
  'src',
  'packages',
  'apps',
  'lib',
  'index',
  'ts',
  'tsx',
  'js',
  'jsx',
]);

export function finding(u: Unit, n: Node, ruleId: RuleId, reason: string): Finding {
  return { ruleId, file: u.path, line: line(u, n), side: u.side, reason };
}

function runtimeImports(root: Node) {
  const imports = new Map<string, Map<string, string>>();
  const addBinding = (spec: string, localName: string, origName: string) => {
    let names = imports.get(spec);
    if (!names) {
      names = new Map<string, string>();
      imports.set(spec, names);
    }
    if (localName) names.set(localName, origName);
  };
  for (const n of descendants(root, 'import_statement')) {
    if (n.children.some((c) => c?.type === 'type')) continue;
    const spec = literal(field(n, 'source'));
    if (!spec) continue;
    const bindings = descendants(n, 'import_specifier');
    let addedAny = false;
    for (const b of bindings) {
      if (b.children.some((c) => c?.type === 'type')) continue;
      const name = literal(field(b, 'name'));
      addBinding(spec, literal(field(b, 'alias')) || name, name);
      addedAny = true;
    }
    const clause = children(n).find((x) => x.type === 'import_clause');
    if (clause) {
      for (const part of children(clause)) {
        if (part.type === 'identifier') {
          addBinding(spec, part.text, 'default');
          addedAny = true;
        } else if (part.type === 'namespace_import' && part.lastNamedChild) {
          addBinding(spec, part.lastNamedChild.text, '*');
          addedAny = true;
        }
      }
    }
    if (!addedAny && !bindings.length && !imports.has(spec)) {
      imports.set(spec, new Map());
    }
  }
  for (const c of descendants(root, 'call_expression')) {
    if (!['require', 'import'].includes(field(c, 'function')?.text ?? '')) continue;
    const spec = args(c)[0];
    if (spec?.type === 'string' && !imports.has(literal(spec)))
      imports.set(literal(spec), new Map());
  }
  return imports;
}

export function assertImports(root: Node): Map<string, string> {
  const bindings = new Map<string, string>();
  const imports = runtimeImports(root);
  for (const spec of ['node:assert', 'node:assert/strict', 'assert', 'assert/strict']) {
    const map = imports.get(spec);
    if (!map) continue;
    for (const [localName, orig] of map) {
      if (orig !== 'default' && orig !== '*') bindings.set(localName, orig);
    }
  }
  return bindings;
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
  const nsNames = [...names.entries()].filter(([, orig]) => orig === '*' || orig === 'default').map(([k]) => k);
  const directMethods = new Set(
    [...names.entries()]
      .filter(([, orig]) => ['spawn', 'spawnSync', 'execFile', 'execFileSync'].includes(orig))
      .map(([k]) => k),
  );
  const spawnMethods = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

  for (const call of calls) {
    const fnChain = chain(field(call, 'function'));
    const isDirect = fnChain.length === 1 && directMethods.has(fnChain[0]!);
    const isNs = fnChain.length === 2 && nsNames.includes(fnChain[0]!) && spawnMethods.has(fnChain[1]!);
    if (!isDirect && !isNs) continue;
    const [executable, argv] = args(call);
    if (!['process.execPath', 'node', 'tsx', 'bun'].includes(literal(executable))) continue;
    if (argv?.type !== 'array') continue;
    for (const elem of children(argv)) {
      let script: Node | null = unwrap(elem);
      if (script?.type === 'identifier') {
        const name = script.text;
        const decl = descendants(root, 'variable_declarator').find(
          (n) => n.startIndex < call.startIndex && field(n, 'name')?.text === name,
        );
        script = unwrap(decl && field(decl, 'value'));
      }
      if (script?.type === 'call_expression' && field(script, 'function')?.text === 'fileURLToPath')
        script = unwrap(args(script)[0]);
      if (
        script?.type === 'new_expression' &&
        field(script, 'constructor')?.text === 'URL' &&
        args(script)[1]?.text === 'import.meta.url'
      )
        script = unwrap(args(script)[0]);
      if (script?.type !== 'string') continue;
      const lit = literal(script);
      const key = resolveLocal(path, lit);
      if (key && isSource(lit) && classify(key + '.ts') === 'prod') return true;
    }
  }
  return false;
}

function functions(root: Node, assertBindings: ReadonlyMap<string, string>) {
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
    const count = descendants(f, 'call_expression').filter((c) => assertion(c, assertBindings)).length;
    if (count) {
      helpers.set(name.text, count);
      if (
        f.parent?.type === 'export_statement' &&
        f.parent.children.some((c) => c?.type === 'default')
      )
        helpers.set('default', count);
    }
  }
  // Support separate `export { verify as check }` and `export default verify`
  for (const exp of descendants(root, 'export_statement')) {
    for (const spec of descendants(exp, 'export_specifier')) {
      const localName = literal(field(spec, 'name'));
      const exportedName = literal(field(spec, 'alias')) || localName;
      const count = helpers.get(localName);
      if (count) helpers.set(exportedName, count);
    }
    if (exp.children.some((c) => c?.type === 'default')) {
      const target = exp.namedChildren.find((c) => c?.type === 'identifier');
      const count = target ? helpers.get(target.text) : undefined;
      if (count) helpers.set('default', count);
    }
  }
  return helpers;
}

function cardinality(fn: Node, root: Node): number {
  let cur: Node | null = fn;
  while (cur?.type === 'call_expression') {
    const tail = chain(cur).at(-1);
    if (tail === 'each' || tail === 'for') {
      const table = field(cur, 'arguments');
      if (table?.type === 'template_string')
        return Math.max(
          0,
          table.text
            .slice(1, -1)
            .split('\n')
            .filter((x) => x.trim()).length - 1,
        );
      let rows = unwrap(args(cur)[0]);
      if (rows?.type === 'identifier') {
        const name = rows.text;
        const binding = descendants(root, 'variable_declarator').find(
          (n) => field(n, 'name')?.text === name,
        );
        if (binding) rows = unwrap(field(binding, 'value'));
      }
      return rows?.type === 'array' ? children(rows).length : 1;
    }
    cur = field(cur, 'function');
  }
  return 1;
}

function findModifierCall(fn: Node, targetName: string): Node | undefined {
  let cur: Node | null = fn;
  while (cur) {
    if (cur.type === 'call_expression') {
      const f = field(cur, 'function');
      if (f && chain(f).at(-1) === targetName) return cur;
      cur = f;
    } else if (cur.type === 'member_expression') {
      cur = field(cur, 'object');
    } else {
      break;
    }
  }
}

function nodeTestOptionSkip(params: Node[]): string | undefined {
  const opt = params.find((p) => p.type === 'object');
  if (!opt) return;
  for (const pair of children(opt)) {
    if (pair.type !== 'pair') continue;
    const key = literal(field(pair, 'key'));
    if (!['skip', 'only', 'todo'].includes(key)) continue;
    const val = unwrap(field(pair, 'value'));
    if (!val) continue;
    if (val.type === 'string' || evalConstBool(val) === true) {
      return '{ ' + key + ' }';
    }
  }
}

function testContextParamName(callback?: Node): string | undefined {
  if (!callback) return;
  const single = field(callback, 'parameter');
  if (single?.type === 'identifier') return single.text;
  const params = field(callback, 'parameters');
  const first = children(params)[0];
  if (!first) return;
  if (first.type === 'identifier') return first.text;
  if (first.type === 'required_parameter' || first.type === 'optional_parameter') {
    const pat = field(first, 'pattern');
    if (pat?.type === 'identifier') return pat.text;
  }
}

function localAliasesIn(callback?: Node): Map<string, string> {
  const aliases = new Map<string, string>();
  if (!callback) return aliases;
  const body = field(callback, 'body');
  if (!body) return aliases;
  for (const decl of descendants(body, 'variable_declarator')) {
    const nameNode = field(decl, 'name');
    const valNode = unwrap(field(decl, 'value'));
    if (
      nameNode?.type === 'identifier' &&
      valNode &&
      ['member_expression', 'subscript_expression', 'identifier'].includes(valNode.type) &&
      !descendants(valNode, 'call_expression').length
    ) {
      aliases.set(nameNode.text, chain(valNode).join('.'));
    }
  }
  return aliases;
}

function pathTokens(p: string): Set<string> {
  const tokens = new Set<string>();
  let cur = '';
  const flush = () => {
    if (cur.length >= 2 && !GENERIC_TEST_TOKENS.has(cur)) tokens.add(cur);
    cur = '';
  };
  for (const ch of p.toLowerCase()) {
    const isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (isAlnum) cur += ch;
    else flush();
  }
  flush();
  return tokens;
}

function mockSpecifier(call: Node): string {
  const first = unwrap(args(call)[0]);
  if (!first) return '';
  if (first.type === 'string') return literal(first);
  if (first.type === 'call_expression' && field(first, 'function')?.text === 'import') {
    return literal(args(first)[0]);
  }
  return '';
}

function isPartialMockFactory(call: Node): boolean {
  const factory = args(call)[1];
  if (!factory) return false;
  return descendants(factory, 'identifier').some((id) =>
    ['importOriginal', 'requireActual'].includes(id.text),
  );
}

function testDeclarations(u: Unit, root: Node, calls: Node[], findings: Finding[]): Case[] {
  const cases: Case[] = [];
  // Track enclosing test/describe nodes to determine if a conditional test.skip(env) is inside an existing test
  const blockNodes: { node: Node; headerChanged: boolean }[] = [];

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
        'ftest',
        'fdescribe',
      ].includes(name!)
    )
      continue;
    if (c.parent?.type === 'call_expression' && field(c.parent, 'function')?.id === c.id) continue;
    const params = args(c);
    const callback = params.find((n) => ['arrow_function', 'function_expression'].includes(n.type));
    const hasTitleArg = params[0]?.type === 'string' || params[0]?.type === 'template_string';

    // Avoid false positives on unrelated local functions like fit(x, y) or test.skip(10)
    if (['fit', 'ftest', 'fdescribe', 'xit', 'xtest', 'xdescribe'].includes(name!)) {
      if (!hasTitleArg && !callback) continue;
    }

    const skipIfCall = findModifierCall(fn, 'skipIf');
    const runIfCall = findModifierCall(fn, 'runIf');
    const skipIfCond = skipIfCall ? args(skipIfCall)[0] : undefined;
    const runIfCond = runIfCall ? args(runIfCall)[0] : undefined;
    const modifier =
      name === 'test' &&
      path.at(-1) === 'skip' &&
      !callback &&
      !hasTitleArg &&
      params[0]?.type !== 'number';
    if (name === 'test' && path.at(-1) === 'skip' && !callback && params[0]?.type === 'number')
      continue;
    if (name === 'it' && path.at(-1) === 'skip' && !callback && params[0]?.type === 'number')
      continue;

    const modCond = modifier ? params[0] : undefined;
    const modConst = modCond ? evalConstBool(modCond) : undefined;
    const skipIfConst = skipIfCond ? evalConstBool(skipIfCond) : undefined;
    const runIfConst = runIfCond ? evalConstBool(runIfCond) : undefined;

    const optionSkip = nodeTestOptionSkip(params);

    const enclosing = blockNodes.findLast((b) => inside(b.node, c));
    const enclosingCase = cases.findLast((t) => inside(t.node, c));
    const isDynamicModifier = modifier && modCond !== undefined && modConst === undefined;
    if (isDynamicModifier && enclosingCase) {
      enclosingCase.hasDynamicSkip = true;
    }
    // Catch dynamic test.skip(env) added to an existing beforeEach/describe block (case-level handled via hasDynamicSkip)
    const insideExistingBlock =
      isDynamicModifier && !enclosingCase && !u.added && !!enclosing && !enclosing.headerChanged;

    const hasDynamicSkip =
      (skipIfCall !== undefined && skipIfConst === undefined) ||
      (runIfCall !== undefined && runIfConst === undefined);

    const disabled =
      name!.startsWith('x') ||
      name!.startsWith('f') ||
      path.includes('todo') ||
      path.includes('only') ||
      path.includes('fixme') ||
      path.includes('fail') ||
      path.includes('fails') ||
      optionSkip !== undefined ||
      (path.includes('skip') &&
        (!modifier || modCond === undefined || modConst === true || insideExistingBlock)) ||
      (skipIfCall !== undefined && skipIfConst === true) ||
      (runIfCall !== undefined && runIfConst === false);

    if (disabled && u.side === 'new' && (changed(u, fn) || (modifier && changed(u, c)) || (optionSkip && changed(u, c)))) {
      findings.push(
        finding(
          u,
          c,
          'FALSUM_TEST_SKIPPED',
          'Test exclusion or focus: ' + path.join('.') + (optionSkip ? ' ' + optionSkip : ''),
        ),
      );
    }

    const headerChanged = u.added || u.changed.has(line(u, c));
    if (callback) blockNodes.push({ node: c, headerChanged });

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
      hasDynamicSkip,
    });
  }
  return cases;
}

export function collect(roots: Map<Unit, Node>, findings: Finding[]): Case[] {
  const helpers = new Map<string, Map<string, number>>();
  const prod = new Set<string>();
  const assertMaps = new Map<Unit, Map<string, string>>();
  for (const [u, root] of roots) {
    const ab = assertImports(root);
    assertMaps.set(u, ab);
    helpers.set(u.side + ':' + moduleKey(u.path), functions(root, ab));
    if (u.side === 'new' && classify(u.path) === 'prod' && u.changed.size)
      prod.add(moduleKey(u.path));
  }
  const all: Case[] = [];
  for (const [u, root] of roots) {
    if (classify(u.path) !== 'test') continue;
    const ab = assertMaps.get(u)!;
    const calls = descendants(root, 'call_expression');
    const imports = runtimeImports(root);
    const local = new Map(helpers.get(u.side + ':' + moduleKey(u.path)));
    let sut = false;
    for (const [spec, bindings] of imports) {
      const key = resolveLocal(u.path, spec);
      if (key) {
        const exported = helpers.get(u.side + ':' + key);
        const allBindingsAreHelpers =
          bindings.size > 0 && [...bindings].every(([, orig]) => exported?.has(orig));
        if (classify(key + '.ts') === 'prod' && !allBindingsAreHelpers) sut = true;
        for (const [name, orig] of bindings) {
          const count = exported?.get(orig);
          if (count) local.set(name, count);
          if (orig === '*' && exported)
            for (const [member, num] of exported) local.set(name + '.' + member, num);
        }
      } else if (!isTestFrameworkOrStdlib(spec)) {
        // Workspace package (e.g. @falsum/core, @acme/api) or runtime SUT module (e.g. "bun")
        sut = true;
      }
    }
    const cases = testDeclarations(u, root, calls, findings);
    const outer: Case = {
      u,
      title: '',
      node: root,
      rows: 1,
      checks: [],
      delegated: 0,
      hasDynamicSkip: false,
    };
    const caseAliases = new Map<Case, Map<string, string>>();
    const caseCtxParam = new Map<Case, string | undefined>();
    for (const tc of cases) {
      caseAliases.set(tc, localAliasesIn(tc.callback));
      caseCtxParam.set(tc, testContextParamName(tc.callback));
    }
    const owner = (n: Node) => cases.findLast((t) => inside(t.node, n)) ?? outer;
    const testTokens = pathTokens(u.path);

    for (const c of calls) {
      const scope = owner(c);
      const a = assertion(c, ab, caseAliases.get(scope));
      if (a) scope.checks.push(a);
      else scope.delegated += local.get(chain(c).join('.')) ?? 0;

      // Context skip: t.skip() / ctx.skip() / this.skip() inside a test callback
      const callChain = chain(c);
      const ctxName = caseCtxParam.get(scope);
      const isContextSkip =
        callChain.length === 2 &&
        callChain[1] === 'skip' &&
        (callChain[0] === 'this' || (ctxName && callChain[0] === ctxName));
      if (isContextSkip) {
        const cond = args(c)[0];
        const constVal = cond ? evalConstBool(cond) : undefined;
        if (cond !== undefined && constVal === undefined && cond.type !== 'string') {
          scope.hasDynamicSkip = true;
        }
      }

      if (u.side !== 'new' || !changed(u, c)) continue;

      if (a?.identity)
        findings.push(finding(u, c, 'FALSUM_TAUTOLOGY', 'Assertion compares identical values'));

      if (isContextSkip) {
        const cond = args(c)[0];
        const constVal = cond ? evalConstBool(cond) : undefined;
        if (cond === undefined || constVal === true || cond.type === 'string') {
          findings.push(
            finding(u, c, 'FALSUM_TEST_SKIPPED', 'Test context skip: ' + callChain.join('.')),
          );
        }
      }

      // Promise .catch(() => {}) silent catch
      if (silentPromiseCatch(c, scope.callback, ab)) {
        findings.push(
          finding(u, c, 'FALSUM_SILENT_CATCH', 'Promise .catch() can swallow a test failure'),
        );
      }

      // Direct SUT Mock Bypass (works in BOTH full-file production AND diff-only archives)
      const mockName = callChain.join('.');
      const isMockCall =
        ['vi.mock', 'jest.mock', 'vi.doMock', 'jest.doMock', 'mock.module'].includes(mockName) ||
        (ctxName && mockName === ctxName + '.mock.module');
      if (isMockCall && !isPartialMockFactory(c)) {
        const spec = mockSpecifier(c);
        const key = resolveLocal(u.path, spec);
        if (key) {
          const stem = key.split('/').at(-1)?.toLowerCase() ?? '';
          const isCollaborator = COLLABORATOR_MODULES.has(stem) && !testTokens.has(stem);
          const mockTokens = pathTokens(key);
          const subjectOverlap = [...mockTokens].some((tok) => testTokens.has(tok));
          const isDirectProd = prod.has(key) || (imports.has(spec) && subjectOverlap);
          if (isDirectProd && !isCollaborator) {
            findings.push(
              finding(u, c, 'FALSUM_MOCK_BYPASS', 'Mock replaces the module under test: ' + spec),
            );
          }
        }
      }
    }
    if (u.side === 'new') {
      for (const n of descendants(root, 'try_statement')) {
        if (changed(u, n) && silentCatch(n, owner(n).callback, ab)) {
          findings.push(finding(u, n, 'FALSUM_SILENT_CATCH', 'Catch can swallow a test failure'));
        }
      }
      // Browser navigation (including custom fixtures like authenticatedPage.goto / cy.visit)
      // and runtime server primitives exercise the SUT without a local TS import.
      const external = calls.some((c) => {
        const parts = chain(c);
        const tail = parts.at(-1);
        return (
          tail === 'goto' ||
          tail === 'visit' ||
          parts.join('.') === 'browser.url' ||
          parts.join('.') === 'Bun.serve'
        );
      });
      const testFile = u.path
        .toLowerCase()
        .split('/')
        .at(-1)!
        .split('.')
        .some((s) => ['test', 'spec', 'servertest', 'e2e'].includes(s));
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
