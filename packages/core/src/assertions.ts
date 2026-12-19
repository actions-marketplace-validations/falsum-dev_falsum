import type { Node } from 'web-tree-sitter';
import { args, chain, children, descendants, field, literal, unwrap } from './ast.ts';

export interface Assertion {
  node: Node;
  actual: Node;
  expected?: Node;
  positive: boolean;
  target: string;
  matcher: string;
  weak: boolean;
  callPresenceOnly: boolean;
  identity: boolean;
  contradiction: boolean;
}

const CLEANUP_METHODS = new Set([
  'rm',
  'rmSync',
  'unlink',
  'unlinkSync',
  'rmdir',
  'close',
  'cleanup',
  'dispose',
  'stop',
  'disconnect',
  'destroy',
  'shutdown',
  'end',
  'terminate',
  'kill',
  'exited',
  'waitForExit',
  'abort',
  'cancel',
]);

const WAIT_METHODS = new Set([
  'waitForURL',
  'waitForNavigation',
  'waitForSelector',
  'waitForLoadState',
]);

const PLAYWRIGHT_STATE_MATCHERS = new Set([
  'toHaveURL',
  'toBeVisible',
  'toHaveText',
  'toContainText',
  'toHaveValue',
  'toHaveAttribute',
  'toHaveCount',
  'toBeHidden',
  'toBeEnabled',
  'toBeDisabled',
]);

const ASSERT_METHODS = new Set([
  'assert',
  'ok',
  'equal',
  'strictEqual',
  'deepEqual',
  'deepStrictEqual',
  'notEqual',
  'notStrictEqual',
  'notDeepEqual',
  'notDeepStrictEqual',
  'throws',
  'rejects',
  'doesNotThrow',
  'doesNotReject',
  'match',
  'doesNotMatch',
  'ifError',
]);

const EQUAL_MATCHERS = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'equal',
  'strictEqual',
  'deepEqual',
  'deepStrictEqual',
  'equals',
]);

const NOT_EQUAL_MATCHERS = new Set([
  'notEqual',
  'notStrictEqual',
  'notDeepEqual',
  'notDeepStrictEqual',
]);

const COMPARISON_OPERATORS = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=', 'in', 'instanceof']);
const UNPARSED = Symbol('unparsed');

function parseNumericToken(raw: string, sign = ''): string | undefined {
  const clean = raw.replaceAll('_', '');
  if (!clean) return;
  if (clean.endsWith('n') || clean.endsWith('N')) {
    try {
      return 'bigint:' + BigInt(sign + clean.slice(0, -1)).toString();
    } catch {
      return;
    }
  }
  const value = Number(sign + clean);
  if (Number.isNaN(value)) return;
  return 'number:' + value;
}

function parsePrimitive(constVal: string): unknown {
  if (constVal.startsWith('number:')) return Number(constVal.slice(7));
  if (constVal.startsWith('bigint:')) return BigInt(constVal.slice(7));
  if (constVal.startsWith('string:')) return constVal.slice(7);
  if (constVal === 'true:true') return true;
  if (constVal === 'false:false') return false;
  if (constVal === 'null:null') return null;
  if (constVal === 'undefined:undefined') return undefined;
  return UNPARSED;
}

export function constant(raw?: Node | null): string | undefined {
  const n = unwrap(raw);
  if (!n) return;
  if (n.type === 'number') return parseNumericToken(n.text);
  if (n.type === 'unary_expression') {
    const op = field(n, 'operator')?.text;
    const arg = unwrap(field(n, 'argument'));
    if ((op === '-' || op === '+') && arg?.type === 'number') {
      return parseNumericToken(arg.text, op);
    }
    return;
  }
  if (['true', 'false', 'null'].includes(n.type)) return n.type + ':' + n.text;
  if (n.type === 'undefined' || (n.type === 'identifier' && n.text === 'undefined'))
    return 'undefined:undefined';
  if (n.type === 'string') return 'string:' + literal(n);
  if (n.type === 'template_string' && !descendants(n, 'template_substitution').length) {
    return 'string:' + literal(n);
  }
  if (n.type === 'object' && children(n).length === 0) return 'empty_object:{}';
  if (n.type === 'array' && children(n).length === 0) return 'empty_array:[]';
}

export function evalConstBool(raw?: Node | null): boolean | undefined {
  const n = unwrap(raw);
  if (!n) return;
  if (n.type === 'true') return true;
  if (n.type === 'false') return false;
  if (n.type === 'unary_expression' && field(n, 'operator')?.text === '!') {
    const inner = evalConstBool(field(n, 'argument'));
    if (inner !== undefined) return !inner;
    const c = constant(field(n, 'argument'));
    if (c !== undefined) return !truthiness(c);
  }
  if (n.type === 'binary_expression') {
    const op = field(n, 'operator')?.text;
    const leftNode = field(n, 'left');
    const rightNode = field(n, 'right');
    if (op === '&&' || op === '||') {
      const l = evalConstBool(leftNode);
      const r = evalConstBool(rightNode);
      if (op === '&&') {
        if (l === false || r === false) return false;
        if (l === true && r === true) return true;
      }
      if (op === '||') {
        if (l === true || r === true) return true;
        if (l === false && r === false) return false;
      }
    }
    if (op === '===' || op === '==' || op === '!==' || op === '!=') {
      const l = constant(leftNode);
      const r = constant(rightNode);
      if (l !== undefined && r !== undefined) {
        const isFreshRef = (v: string) => v === 'empty_object:{}' || v === 'empty_array:[]';
        if (isFreshRef(l) || isFreshRef(r)) {
          if (isFreshRef(l) && isFreshRef(r)) {
            return op === '===' || op === '==' ? false : true;
          }
          if (op === '===' || op === '!==') return op === '!==';
          return;
        }
        if (op === '===' || op === '!==') {
          const eq = l === r;
          return op === '===' ? eq : !eq;
        }
        const lv = parsePrimitive(l);
        const rv = parsePrimitive(r);
        if (lv !== UNPARSED && rv !== UNPARSED) {
          // Intentional JS loose equality evaluation on parsed constant primitives
          // eslint-disable-next-line eqeqeq
          const eq = lv == rv;
          return op === '==' ? eq : !eq;
        }
      }
    }
  }
  if (n.type === 'call_expression' && field(n, 'function')?.text === 'Boolean') {
    const arg = args(n)[0];
    const b = evalConstBool(arg);
    if (b !== undefined) return b;
    const c = constant(arg);
    if (c !== undefined) return truthiness(c);
  }
}

export function truthiness(constVal: string): boolean {
  if (
    constVal === 'false:false' ||
    constVal === 'null:null' ||
    constVal === 'undefined:undefined' ||
    constVal === 'number:0' ||
    constVal === 'bigint:0' ||
    constVal === 'string:'
  )
    return false;
  return true;
}

export function targetKey(raw: Node, aliases?: ReadonlyMap<string, string>): string {
  const n = unwrap(raw) ?? raw;
  let base: string;
  if (n.type === 'call_expression') {
    base = [...n.text].filter((ch) => ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r').join('');
  } else {
    base = chain(n).join('.');
  }
  if (!aliases?.size) return base;
  const parts = base.split('.');
  const mapped = aliases.get(parts[0]!);
  if (!mapped) return base;
  return [mapped, ...parts.slice(1)].join('.');
}

function isEmptyObjectLiteral(raw?: Node | null): boolean {
  const n = unwrap(raw);
  return n?.type === 'object' && children(n).length === 0;
}

export function assertion(
  n: Node,
  assertBindings?: ReadonlyMap<string, string>,
  aliases?: ReadonlyMap<string, string>,
): Assertion | undefined {
  const names = chain(n);
  if (!names.length) return;
  let matcher = names.at(-1)!;
  const params = args(n);
  let actual = params[0];
  let expected = params[1];

  if (names[0] === 'expect') {
    let inner = unwrap(field(n, 'function'));
    while (inner?.type === 'member_expression' || inner?.type === 'subscript_expression') {
      inner = unwrap(field(inner, 'object'));
    }
    const innerChain = inner?.type === 'call_expression' ? chain(inner).join('.') : '';
    if (!['expect', 'expect.soft', 'expect.poll'].includes(innerChain)) return;
    actual = args(inner!)[0];
    const polled = innerChain === 'expect.poll' ? unwrap(actual) : null;
    if (polled && (polled.type === 'arrow_function' || polled.type === 'function_expression')) {
      const body = field(polled, 'body');
      if (body && body.type !== 'statement_block') {
        actual = body;
      } else if (body?.type === 'statement_block') {
        const stmts = children(body);
        const firstRet = stmts.length === 1 && stmts[0]?.type === 'return_statement' ? children(stmts[0])[0] : null;
        if (firstRet) actual = firstRet;
      }
    }
    expected = params[0];
  } else if (names[0] === 'assert' && assertBindings?.get('assert') !== '__SHADOWED__') {
    if (names.length > 1 && !ASSERT_METHODS.has(matcher)) return;
  } else {
    const imported = assertBindings?.get(names[0]!);
    if (imported === 'default' || imported === '*') {
      if (names.length === 1) matcher = 'assert';
      else if (!ASSERT_METHODS.has(matcher)) return;
    } else if (imported && ASSERT_METHODS.has(imported) && names.length === 1) {
      matcher = imported;
    } else if (
      names.length === 1 &&
      ['strictEqual', 'deepStrictEqual', 'deepEqual'].includes(names[0]!)
    ) {
      matcher = names[0]!;
    } else {
      return;
    }
  }

  if (!actual) return;
  const equal = EQUAL_MATCHERS.has(matcher);
  const notEqual = NOT_EQUAL_MATCHERS.has(matcher);
  const positive = !names.includes('not') && !notEqual;
  const evalAsConst = (node?: Node | null): string | undefined => {
    const c = constant(node);
    if (c !== undefined) return c;
    const b = evalConstBool(node);
    if (b === true) return 'true:true';
    if (b === false) return 'false:false';
    return undefined;
  };
  const left = evalAsConst(actual);
  const right = expected && evalAsConst(expected);
  const unwrappedActual = unwrap(actual) ?? actual;
  const unwrappedExpected = unwrap(expected);
  const identical =
    (left !== undefined && left === right) ||
    (['identifier', 'member_expression', 'subscript_expression'].includes(unwrappedActual.type) &&
      unwrappedActual.text === unwrappedExpected?.text &&
      !descendants(unwrappedActual, 'call_expression').length);

  const isComparisonExpr =
    unwrappedActual.type === 'binary_expression' &&
    COMPARISON_OPERATORS.has(field(unwrappedActual, 'operator')?.text ?? '');

  const expectedChain = unwrappedExpected?.type === 'call_expression' ? chain(unwrappedExpected).join('.') : '';
  const weak =
    (positive &&
      (['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'toBeInstanceOf', 'toBeTypeOf'].includes(matcher) ||
        (['ok', 'assert'].includes(matcher) && !isComparisonExpr))) ||
    (!positive && ['toBeUndefined', 'toBeNull'].includes(matcher)) ||
    (positive && matcher === 'toMatchObject' && isEmptyObjectLiteral(expected)) ||
    ['expect.anything', 'expect.any'].includes(expectedChain) ||
    (expectedChain === 'expect.objectContaining' &&
      isEmptyObjectLiteral(args(unwrappedExpected!)[0]));

  const callPresenceOnly = positive && matcher === 'toHaveBeenCalled';

  const identity =
    (positive &&
      ((equal && identical) ||
        (['ok', 'assert', 'toBeTruthy'].includes(matcher) &&
          left !== undefined &&
          truthiness(left)) ||
        (matcher === 'toBeFalsy' && left !== undefined && !truthiness(left)) ||
        (matcher === 'toBeNull' && left === 'null:null') ||
        (matcher === 'toBeUndefined' && left === 'undefined:undefined') ||
        (matcher === 'toBeDefined' && left !== undefined && left !== 'undefined:undefined'))) ||
    (!positive &&
      ((equal || notEqual) && left !== undefined && right !== undefined && left !== right ||
        (matcher === 'toBeNull' && left !== undefined && left !== 'null:null') ||
        (matcher === 'toBeUndefined' && left !== undefined && left !== 'undefined:undefined') ||
        (matcher === 'toBeTruthy' && left !== undefined && !truthiness(left)) ||
        (matcher === 'toBeFalsy' && left !== undefined && truthiness(left))));

  const contradiction =
    positive &&
    ((equal && left !== undefined && right !== undefined && left !== right) ||
      (['ok', 'assert'].includes(matcher) && left === 'false:false'));

  return {
    node: n,
    actual,
    ...(expected ? { expected } : {}),
    positive,
    target: targetKey(actual, aliases),
    matcher,
    weak,
    callPresenceOnly,
    identity,
    contradiction,
  };
}

export function inside(parent: Node, n: Node): boolean {
  return parent.startIndex <= n.startIndex && parent.endIndex >= n.endIndex;
}

function directCall(statement: Node): Node | undefined {
  let n: Node | null = children(statement)[0] ?? null;
  if (n?.type === 'await_expression') n = children(n)[0] ?? null;
  n = unwrap(n);
  if (
    ['expression_statement', 'return_statement'].includes(statement.type) &&
    n?.type === 'call_expression'
  )
    return n;
}

function callbackHasDone(callback?: Node): boolean {
  if (!callback) return false;
  const params = field(callback, 'parameters') ?? field(callback, 'parameter');
  return (
    !!params &&
    (params.text === 'done' || descendants(params, 'identifier').some((n) => n.text === 'done'))
  );
}

const FUNCTION_TYPES = new Set([
  'arrow_function',
  'function_expression',
  'function_declaration',
  'method_definition',
  'class_declaration',
  'class',
]);

const LOOP_OR_SWITCH_TYPES = new Set([
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
  'switch_statement',
]);

function hasEarlyExit(stmt: Node, insideLoopOrSwitch = false): boolean {
  if (stmt.type === 'return_statement') return true;
  if (stmt.type === 'break_statement' || stmt.type === 'continue_statement') {
    const hasLabel = children(stmt).some((c) => c.type === 'statement_identifier');
    return hasLabel || !insideLoopOrSwitch;
  }
  if (FUNCTION_TYPES.has(stmt.type)) return false;
  const nestedLoop = insideLoopOrSwitch || LOOP_OR_SWITCH_TYPES.has(stmt.type);
  for (const child of children(stmt)) {
    if (hasEarlyExit(child, nestedLoop)) return true;
  }
  return false;
}

function isFailCall(call: Node): boolean {
  return ['fail', 'assert.fail', 'expect.fail', 'expect.unreachable'].includes(
    chain(call).join('.'),
  );
}

function propagates(
  stmt: Node,
  error: string,
  done: boolean,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  if (stmt.type === 'statement_block' || stmt.type === 'else_clause') {
    const statements = children(stmt);
    if (statements.slice(0, -1).some((s) => hasEarlyExit(s))) return false;
    const last = statements.at(-1);
    return !!last && propagates(last, error, done, assertBindings);
  }
  if (stmt.type === 'if_statement') {
    const yes = field(stmt, 'consequence'),
      no = field(stmt, 'alternative');
    return (
      !!yes &&
      !!no &&
      propagates(yes, error, done, assertBindings) &&
      propagates(no, error, done, assertBindings)
    );
  }
  if (stmt.type === 'throw_statement') {
    // Re-throwing the caught error, a rebound variable, or a wrapped Error({ cause })
    return children(stmt).length > 0;
  }
  const call = directCall(stmt);
  if (call && isFailCall(call)) return true;
  if (call && error) {
    const a = assertion(call, assertBindings);
    if (
      a &&
      a.positive &&
      a.target === error &&
      ['ifError', 'toBeFalsy', 'toBeUndefined', 'toBeNull'].includes(a.matcher)
    ) {
      return true;
    }
  }
  return (
    done &&
    !!error &&
    !!call &&
    field(call, 'function')?.text === 'done' &&
    args(call)[0]?.text === error
  );
}

function insideLifecycleHook(n: Node): boolean {
  for (let parent = n.parent; parent; parent = parent.parent) {
    if (
      parent.type === 'call_expression' &&
      ['beforeEach', 'beforeAll', 'afterEach', 'afterAll'].includes(chain(parent).at(-1)!)
    )
      return true;
  }
  return false;
}

function isInsideNamedNonTestHelper(n: Node, callback?: Node): boolean {
  if (callback) return false;
  for (let parent = n.parent; parent; parent = parent.parent) {
    if (['function_declaration', 'arrow_function', 'function_expression'].includes(parent.type)) {
      return true;
    }
  }
  return false;
}

function assignedErrorTarget(caughtBlock: Node, error: string): string | undefined {
  if (!error) return;
  for (const stmt of children(caughtBlock)) {
    const expr = stmt.type === 'expression_statement' ? unwrap(children(stmt)[0]) : null;
    if (expr?.type === 'assignment_expression') {
      const right = unwrap(field(expr, 'right'));
      const left = field(expr, 'left');
      if (right?.text === error && left) return chain(left).join('.');
    }
  }
}

function hasStrictPostAssertion(
  anchor: Node,
  calls: Node[],
  capturedVar: string | undefined,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  let next = anchor.nextNamedSibling;
  let inspected = 0;
  while (next && inspected < 4) {
    if (next.type === 'comment') {
      next = next.nextNamedSibling;
      continue;
    }
    inspected += 1;
    const post = directCall(next);
    const check = post && assertion(post, assertBindings);
    if (check && !check.weak && !check.identity) {
      if (
        capturedVar &&
        (check.target === capturedVar || check.target.startsWith(capturedVar + '.'))
      ) {
        return true;
      }
      const target = check.target.toLowerCase();
      const failure = ['fail', 'error', 'reject', 'catch', 'threw', 'thrown'].some((p) =>
        target.includes(p),
      );
      const receiver = chain(check.actual)[0];
      if (
        failure &&
        (calls.some((c) => chain(c)[0] === receiver) ||
          descendants(anchor, 'identifier').some((id) => id.text === receiver))
      ) {
        return true;
      }
    }
    next = next.nextNamedSibling;
  }
  return false;
}

function hasLoopExit(node: Node): boolean {
  for (const ch of children(node)) {
    if (ch.type === 'break_statement' || ch.type === 'return_statement') return true;
    if (FUNCTION_TYPES.has(ch.type)) continue;
    if (hasLoopExit(ch)) return true;
  }
  return false;
}

function hasInfiniteLoopSetup(body: Node): boolean {
  const stmts = children(body).filter((s) => s.type !== 'comment');
  if (!stmts.length) return false;
  let foundLoop = false;
  for (const stmt of stmts) {
    let isInfLoop = false;
    if (stmt.type === 'while_statement') {
      const cond = unwrap(field(stmt, 'condition'));
      isInfLoop = Boolean(cond && evalConstBool(cond) === true);
    } else if (stmt.type === 'for_statement') {
      const cond = field(stmt, 'condition');
      isInfLoop = !cond || cond.type === 'empty_statement';
    }
    if (isInfLoop) {
      const loopBody = field(stmt, 'body');
      if (!loopBody) return false;
      const hasWork = descendants(loopBody, ['call_expression', 'await_expression']).length > 0;
      if (!hasWork || hasLoopExit(loopBody)) return false;
      foundLoop = true;
      continue;
    }
    const stmtCalls = descendants(stmt, 'call_expression');
    if (stmtCalls.some((c) => !CLEANUP_METHODS.has(chain(c).at(-1)!))) return false;
  }
  return foundLoop;
}

function isCleanupRaceElement(raw: Node): boolean {
  const el = unwrap(raw);
  if (!el) return false;
  if (el.type === 'identifier') {
    const lower = el.text.toLowerCase();
    return ['exit', 'close', 'cleanup', 'shutdown', 'timeout', 'timer'].some((k) =>
      lower.includes(k),
    );
  }
  if (el.type === 'member_expression') {
    const innerCalls = descendants(el, 'call_expression');
    if (innerCalls.some((c) => !CLEANUP_METHODS.has(chain(c).at(-1)!))) return false;
    return CLEANUP_METHODS.has(chain(el).at(-1) ?? '');
  }
  if (el.type === 'call_expression') {
    const innerCalls = [el, ...descendants(el, 'call_expression')];
    return innerCalls.every((c) => CLEANUP_METHODS.has(chain(c).at(-1) ?? ''));
  }
  if (el.type === 'new_expression' && field(el, 'constructor')?.text === 'Promise') {
    const cb = unwrap(args(el)[0]);
    if (!cb || !['arrow_function', 'function_expression'].includes(cb.type)) return false;
    const cbCalls = descendants(cb, 'call_expression');
    return (
      cbCalls.length > 0 &&
      cbCalls.every((c) => {
        const full = chain(c).join('.');
        const tail = chain(c).at(-1) ?? '';
        return full === 'setTimeout' || full === 'clearTimeout' || CLEANUP_METHODS.has(tail);
      })
    );
  }
  return false;
}

function isExitCleanupRace(calls: Node[]): boolean {
  if (!calls.length) return false;
  const raceCalls: Node[] = [];
  for (const c of calls) {
    const full = chain(c).join('.');
    if (full === 'Promise.race' || full === 'Promise.allSettled') {
      const arr = unwrap(args(c)[0]);
      if (!arr || arr.type !== 'array') return false;
      const elems = children(arr);
      if (!elems.length || !elems.every(isCleanupRaceElement)) return false;
      raceCalls.push(c);
    }
  }
  if (!raceCalls.length) return false;
  return calls.every((c) => {
    if (raceCalls.includes(c)) return true;
    const full = chain(c).join('.');
    const tail = chain(c).at(-1) ?? '';
    if (CLEANUP_METHODS.has(tail)) return true;
    if (full === 'setTimeout' || full === 'clearTimeout') {
      return raceCalls.some((r) => inside(r, c));
    }
    return false;
  });
}

function provablyRejectsFallback(check: Assertion, effectiveFallback: string): boolean {
  const expectedNode = unwrap(check.expected);
  const expectedConst = constant(expectedNode);

  if (!check.positive) {
    // Only negated equality against the exact fallback constant provably fails on fallback
    if (EQUAL_MATCHERS.has(check.matcher) || NOT_EQUAL_MATCHERS.has(check.matcher)) {
      return expectedConst !== undefined && expectedConst === effectiveFallback;
    }
    return false;
  }

  if (EQUAL_MATCHERS.has(check.matcher)) {
    if (
      expectedNode &&
      (expectedNode.type === 'array' || expectedNode.type === 'object') &&
      children(expectedNode).length > 0
    ) {
      return true;
    }
    return expectedConst !== undefined && expectedConst !== effectiveFallback;
  }

  if (check.matcher === 'toContain' || check.matcher === 'toContainEqual') {
    if (
      ['empty_array:[]', 'empty_object:{}', 'null:null', 'undefined:undefined'].includes(
        effectiveFallback,
      )
    ) {
      return true;
    }
    if (effectiveFallback === 'string:') {
      return expectedConst !== undefined && expectedConst !== 'string:';
    }
    return false;
  }

  if (check.matcher === 'toHaveProperty') {
    return [
      'empty_object:{}',
      'empty_array:[]',
      'null:null',
      'undefined:undefined',
      'string:',
      'false:false',
      'number:0',
    ].includes(effectiveFallback);
  }

  if (check.matcher === 'toMatchObject') {
    return ['empty_object:{}', 'empty_array:[]', 'null:null', 'undefined:undefined'].includes(
      effectiveFallback,
    );
  }

  if (check.matcher === 'toHaveLength') {
    if (['null:null', 'undefined:undefined', 'empty_object:{}'].includes(effectiveFallback)) {
      return true;
    }
    if (effectiveFallback === 'empty_array:[]' || effectiveFallback === 'string:') {
      const n = expectedConst ? parsePrimitive(expectedConst) : UNPARSED;
      return typeof n === 'number' && n > 0;
    }
    return false;
  }

  if (check.matcher === 'toBeGreaterThan' || check.matcher === 'toBeGreaterThanOrEqual') {
    const n = expectedConst ? parsePrimitive(expectedConst) : UNPARSED;
    if (typeof n !== 'number') return false;
    if (!effectiveFallback.startsWith('number:')) return true;
    const fb = Number(effectiveFallback.slice(7));
    return check.matcher === 'toBeGreaterThan' ? fb <= n : fb < n;
  }

  return false;
}

function hasStrictNonFallbackPostAssertion(
  anchor: Node,
  assignedVar: string,
  fallbackConst: string,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  let next = anchor.nextNamedSibling;
  let inspected = 0;
  while (next && inspected < 4) {
    if (next.type === 'comment') {
      next = next.nextNamedSibling;
      continue;
    }
    inspected += 1;
    const post = directCall(next);
    const check = post && assertion(post, assertBindings);
    if (
      check &&
      !check.weak &&
      !check.identity &&
      (check.target === assignedVar || check.target.startsWith(assignedVar + '.'))
    ) {
      let effectiveFallback = fallbackConst;
      if (check.target !== assignedVar) {
        const prop = check.target.slice(assignedVar.length + 1);
        if (
          prop === 'length' &&
          (fallbackConst === 'empty_array:[]' || fallbackConst === 'string:')
        ) {
          effectiveFallback = 'number:0';
        } else {
          effectiveFallback = 'undefined:undefined';
        }
      }
      if (provablyRejectsFallback(check, effectiveFallback)) return true;
    }
    next = next.nextNamedSibling;
  }
  return false;
}

function directAssignedTarget(call: Node): { stmt: Node; name: string } | undefined {
  let expr: Node = call;
  while (expr.parent?.type === 'parenthesized_expression') expr = expr.parent;
  if (expr.parent?.type === 'await_expression') {
    expr = expr.parent;
    while (expr.parent?.type === 'parenthesized_expression') expr = expr.parent;
  }
  const parent = expr.parent;
  if (parent?.type === 'variable_declarator' && field(parent, 'value')?.id === expr.id) {
    const nameNode = field(parent, 'name');
    const decl = parent.parent;
    if (
      nameNode?.type === 'identifier' &&
      decl &&
      (decl.type === 'lexical_declaration' || decl.type === 'variable_declaration')
    ) {
      return { stmt: decl, name: nameNode.text };
    }
  }
  if (
    parent?.type === 'assignment_expression' &&
    field(parent, 'right')?.id === expr.id &&
    parent.parent?.type === 'expression_statement'
  ) {
    const left = field(parent, 'left');
    if (left && (left.type === 'identifier' || left.type === 'member_expression')) {
      return { stmt: parent.parent, name: chain(left).join('.') };
    }
  }
  return undefined;
}

function hasPlaywrightWaitPostAssertion(
  anchor: Node,
  receiver: string,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  let next = anchor.nextNamedSibling;
  let inspected = 0;
  while (next && inspected < 4) {
    if (next.type === 'comment') {
      next = next.nextNamedSibling;
      continue;
    }
    inspected += 1;
    const post = directCall(next);
    const check = post && assertion(post, assertBindings);
    if (
      check &&
      check.positive &&
      !check.weak &&
      !check.identity &&
      PLAYWRIGHT_STATE_MATCHERS.has(check.matcher) &&
      (check.target === receiver || check.target.startsWith(receiver + '.'))
    ) {
      return true;
    }
    next = next.nextNamedSibling;
  }
  return false;
}

export type SilentCatchKind = false | 'block' | 'warn';

function isStandaloneStatementCall(call: Node): boolean {
  let expr: Node = call;
  while (expr.parent?.type === 'parenthesized_expression') expr = expr.parent;
  if (expr.parent?.type === 'await_expression') {
    expr = expr.parent;
    while (expr.parent?.type === 'parenthesized_expression') expr = expr.parent;
  }
  return expr.parent?.type === 'expression_statement';
}

function enclosingStatement(call: Node): Node | undefined {
  let cur: Node | null = call;
  while (cur && cur.parent) {
    if (FUNCTION_TYPES.has(cur.parent.type) || cur.parent.type === 'return_statement') {
      return undefined;
    }
    if (cur.parent.type === 'statement_block' || cur.parent.type === 'program') {
      return cur.type === 'return_statement' ? undefined : cur;
    }
    cur = cur.parent;
  }
  return undefined;
}

function isEmptyOrUndefinedHandlerBody(body: Node): boolean {
  if (body.type === 'statement_block') {
    return children(body).filter((c) => c.type !== 'comment').length === 0;
  }
  return constant(body) === 'undefined:undefined';
}

function hasRejectsPostAssertion(
  anchor: Node,
  promiseIdent: string,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  let next = anchor.nextNamedSibling;
  let inspected = 0;
  while (next && inspected < 4) {
    if (next.type === 'comment') {
      next = next.nextNamedSibling;
      continue;
    }
    inspected += 1;
    // Reassignment of the promise variable invalidates the earlier unhandled-rejection guard
    const reassigned = descendants(next, ['assignment_expression', 'augmented_assignment_expression']).some(
      (a) => {
        const lhs = unwrap(field(a, 'left'));
        return lhs?.type === 'identifier' && lhs.text === promiseIdent;
      },
    );
    if (reassigned) return false;
    const post = directCall(next);
    const check = post && assertion(post, assertBindings);
    if (
      check &&
      check.positive &&
      !check.weak &&
      !check.identity &&
      check.target === promiseIdent &&
      chain(check.node).includes('rejects')
    ) {
      return true;
    }
    next = next.nextNamedSibling;
  }
  return false;
}

export function tryContainsAssertion(
  n: Node,
  assertBindings?: ReadonlyMap<string, string>,
  delegatedHelpers?: ReadonlyMap<string, number>,
): boolean {
  const body = field(n, 'body');
  if (!body) return false;
  const calls = descendants(body, 'call_expression');
  const bodyStmts = children(body).filter((s) => s.type !== 'comment');
  const last = bodyStmts.at(-1);
  const guard = last && directCall(last);
  const guardIsFailureTrap = Boolean(
    last &&
      !bodyStmts.slice(0, -1).some((s) => hasEarlyExit(s)) &&
      (last.type === 'throw_statement' ||
        (guard && (assertion(guard, assertBindings)?.contradiction || isFailCall(guard)))),
  );
  return calls.some(
    (c) =>
      (!guardIsFailureTrap || c.id !== guard?.id) &&
      (assertion(c, assertBindings) ||
        chain(c).join('.') === 'console.assert' ||
        (delegatedHelpers?.get(chain(c).join('.')) ?? 0) > 0),
  );
}

export function promiseCatchContainsAssertion(
  call: Node,
  assertBindings?: ReadonlyMap<string, string>,
  delegatedHelpers?: ReadonlyMap<string, number>,
): boolean {
  const fn = unwrap(field(call, 'function'));
  const obj = fn && field(fn, 'object');
  const targetCalls = obj ? descendants(obj, 'call_expression') : [];
  if (obj?.type === 'call_expression') targetCalls.push(obj);
  return targetCalls.some(
    (c) =>
      Boolean(assertion(c, assertBindings)) ||
      (delegatedHelpers?.get(chain(c).join('.')) ?? 0) > 0,
  );
}

export function silentCatch(
  n: Node,
  callback?: Node,
  assertBindings?: ReadonlyMap<string, string>,
  isNonTestFile = false,
  caseHasStrictAssert = false,
  delegatedHelpers?: ReadonlyMap<string, number>,
): SilentCatchKind {
  const handler = field(n, 'handler');
  if (!handler) return false;
  const body = field(n, 'body')!;
  const caught = field(handler, 'body')!;
  const error = field(handler, 'parameter')?.text ?? '';
  if (propagates(caught, error, callbackHasDone(callback), assertBindings)) return false;
  const calls = descendants(body, 'call_expression');
  const bodyStmts = children(body).filter((s) => s.type !== 'comment');
  const last = bodyStmts.at(-1);
  const guard = last && directCall(last);
  const guardIsFailureTrap = Boolean(
    last &&
      !bodyStmts.slice(0, -1).some((s) => hasEarlyExit(s)) &&
      (last.type === 'throw_statement' ||
        (guard && (assertion(guard, assertBindings)?.contradiction || isFailCall(guard)))),
  );
  const nonGuardChecks = calls.some(
    (c) =>
      (!guardIsFailureTrap || c.id !== guard?.id) &&
      (assertion(c, assertBindings) ||
        chain(c).join('.') === 'console.assert' ||
        (delegatedHelpers?.get(chain(c).join('.')) ?? 0) > 0),
  );
  // Real assertions or delegated assertion helpers inside try {} can never be excused
  if (nonGuardChecks) return 'block';
  if (guardIsFailureTrap) {
    if (
      error &&
      children(caught).some((stmt) => {
        const call = directCall(stmt);
        const a = call && assertion(call, assertBindings);
        return (
          a &&
          !a.weak &&
          !a.identity &&
          (a.target === error || a.target.startsWith(error + '.'))
        );
      })
    )
      return false;
    return 'block';
  }
  if (insideLifecycleHook(n)) return false;
  if (isInsideNamedNonTestHelper(n, callback)) return false;
  if (isNonTestFile && !callback) return false;
  if (hasInfiniteLoopSetup(body)) return false;
  if (calls.length && (calls.every((c) => CLEANUP_METHODS.has(chain(c).at(-1)!)) || isExitCleanupRace(calls)))
    return false;
  const captured = assignedErrorTarget(caught, error);
  if (hasStrictPostAssertion(n, calls, captured, assertBindings)) return false;
  return caseHasStrictAssert ? 'warn' : 'block';
}

export function silentPromiseCatch(
  call: Node,
  callback?: Node,
  assertBindings?: ReadonlyMap<string, string>,
  isNonTestFile = false,
  caseHasStrictAssert = false,
  delegatedHelpers?: ReadonlyMap<string, number>,
): SilentCatchKind {
  const fn = unwrap(field(call, 'function'));
  const isMemberCatch =
    fn?.type === 'member_expression' && literal(field(fn, 'property')) === 'catch';
  const isSubscriptCatch =
    fn?.type === 'subscript_expression' && literal(unwrap(field(fn, 'index'))) === 'catch';
  if (!isMemberCatch && !isSubscriptCatch) return false;
  const handler = unwrap(args(call)[0]);
  if (!handler || !['arrow_function', 'function_expression'].includes(handler.type)) return false;

  const obj = field(fn!, 'object');
  const targetCalls = obj ? descendants(obj, 'call_expression') : [];
  if (obj?.type === 'call_expression') targetCalls.push(obj);
  const hasChecksInChain = targetCalls.some(
    (c) =>
      Boolean(assertion(c, assertBindings)) ||
      (delegatedHelpers?.get(chain(c).join('.')) ?? 0) > 0,
  );

  const paramNode = field(handler, 'parameter') ?? children(field(handler, 'parameters'))[0];
  const error =
    paramNode?.type === 'required_parameter'
      ? (field(paramNode, 'pattern')?.text ?? '')
      : (paramNode?.text ?? '');
  const body = field(handler, 'body');
  if (!body) return false;

  // Unconditional propagation (`catch(e => { throw e; })`, `catch(e => fail())`) is safe
  if (body.type === 'statement_block') {
    if (propagates(body, error, callbackHasDone(callback), assertBindings)) return false;
  } else if (
    body.type === 'call_expression' &&
    (isFailCall(body) ||
      (error &&
        (() => {
          const a = assertion(body, assertBindings);
          return Boolean(
            a &&
              a.positive &&
              a.target === error &&
              ['ifError', 'toBeFalsy', 'toBeUndefined', 'toBeNull'].includes(a.matcher),
          );
        })()) ||
      (callbackHasDone(callback) &&
        error &&
        field(body, 'function')?.text === 'done' &&
        args(body)[0]?.text === error))
  ) {
    return false;
  }

  // Catching a chained assertion or assertion helper ALWAYS swallows failures
  if (hasChecksInChain) return 'block';
  if (insideLifecycleHook(call)) return false;
  // Cleanup calls like unlink(f).catch(() => {}) or property promises like proc.exited.catch(() => {}) are legitimate
  const objTail = obj ? chain(obj).at(-1) : undefined;
  if (targetCalls.length === 0 && objTail && CLEANUP_METHODS.has(objTail)) return false;
  if (targetCalls.length > 0 && targetCalls.every((c) => CLEANUP_METHODS.has(chain(c).at(-1)!)))
    return false;
  if (isInsideNamedNonTestHelper(call, callback)) return false;
  if (isNonTestFile && !callback) return false;

  // Standalone unhandled-rejection silencer on a promise identifier later strictly asserted via positive `.rejects`
  // (e.g. `promise.catch(() => {}); await vi.runAllTimersAsync(); await expect(promise).rejects.toThrow(...)`)
  const standaloneNoopStmt =
    call.parent?.type === 'expression_statement'
      ? call.parent
      : call.parent?.type === 'unary_expression' &&
          field(call.parent, 'operator')?.text === 'void' &&
          call.parent.parent?.type === 'expression_statement'
        ? call.parent.parent
        : undefined;
  if (
    obj?.type === 'identifier' &&
    standaloneNoopStmt &&
    isEmptyOrUndefinedHandlerBody(body) &&
    hasRejectsPostAssertion(standaloneNoopStmt, obj.text, assertBindings)
  ) {
    return false;
  }

  // Playwright navigation/DOM wait helpers with a real recovery action (e.g.
  // `await page.waitForURL(...).catch(() => { page.goto(...); })`) followed immediately by a
  // positive Playwright state assertion (`expect(page).toHaveURL(...)`) are safe.
  // Empty catches and assigned return values still fall through to strict checks.
  const hasCatchAction =
    body.type === 'statement_block'
      ? descendants(body, 'call_expression').length > 0
      : body.type === 'call_expression';
  if (
    hasCatchAction &&
    isStandaloneStatementCall(call) &&
    targetCalls.length > 0 &&
    targetCalls.every((c) => WAIT_METHODS.has(chain(c).at(-1)!))
  ) {
    const waitReceiver = obj ? chain(obj)[0] : undefined;
    const waitAnchor = enclosingStatement(call);
    if (
      waitReceiver &&
      waitAnchor &&
      hasPlaywrightWaitPostAssertion(waitAnchor, waitReceiver, assertBindings)
    ) {
      return false;
    }
  }

  // Expression-bodied arrow: `.catch(e => e)` or `.catch(() => [])` directly assigned to a variable asserted strictly later
  if (body.type !== 'statement_block') {
    const unwrappedBody = unwrap(body);
    const fallbackConst = constant(unwrappedBody);
    const isErrorPassthrough = Boolean(error && unwrappedBody?.text === error);
    if (isErrorPassthrough || fallbackConst !== undefined) {
      const target = directAssignedTarget(call);
      if (target) {
        if (
          isErrorPassthrough &&
          hasStrictPostAssertion(target.stmt, targetCalls, target.name, assertBindings)
        )
          return false;
        if (
          fallbackConst !== undefined &&
          hasStrictNonFallbackPostAssertion(
            target.stmt,
            target.name,
            fallbackConst,
            assertBindings,
          )
        )
          return false;
        return 'block';
      }
    }
    if (!isStandaloneStatementCall(call)) return 'block';
    return caseHasStrictAssert ? 'warn' : 'block';
  }

  // Statement-block catch capturing error into an outer variable strictly asserted after
  const captured = assignedErrorTarget(body, error);
  const anchor = enclosingStatement(call);
  if (anchor && hasStrictPostAssertion(anchor, targetCalls, captured, assertBindings)) return false;
  if (!isStandaloneStatementCall(call)) return 'block';
  return caseHasStrictAssert ? 'warn' : 'block';
}
