import type { Node } from 'web-tree-sitter';
import { args, chain, children, descendants, field, literal, unwrap } from './ast.ts';

export interface Assertion {
  node: Node;
  actual: Node;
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

export function constant(raw?: Node | null): string | undefined {
  const n = unwrap(raw);
  if (!n) return;
  if (n.type === 'number') return 'number:' + Number(n.text.replaceAll('_', ''));
  if (n.type === 'unary_expression') {
    const op = field(n, 'operator')?.text;
    const arg = unwrap(field(n, 'argument'));
    if ((op === '-' || op === '+') && arg?.type === 'number') {
      return 'number:' + Number(op + arg.text.replaceAll('_', ''));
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
        const eq = l === r;
        return op === '===' || op === '==' ? eq : !eq;
      }
    }
  }
  if (n.type === 'call_expression' && field(n, 'function')?.text === 'Boolean') {
    const c = constant(args(n)[0]);
    if (c !== undefined) return truthiness(c);
  }
}

function truthiness(constVal: string): boolean {
  if (
    constVal === 'false:false' ||
    constVal === 'null:null' ||
    constVal === 'undefined:undefined' ||
    constVal === 'number:0' ||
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
    let inner = field(n, 'function');
    while (inner?.type === 'member_expression' || inner?.type === 'subscript_expression') {
      inner = field(inner, 'object');
    }
    const innerChain = inner?.type === 'call_expression' ? chain(inner).join('.') : '';
    if (!['expect', 'expect.soft', 'expect.poll'].includes(innerChain)) return;
    actual = args(inner!)[0];
    if (innerChain === 'expect.poll' && actual?.type === 'arrow_function') {
      const body = field(actual, 'body');
      if (body && body.type !== 'statement_block') {
        actual = body;
      } else if (body?.type === 'statement_block') {
        const stmts = children(body);
        if (stmts.length === 1 && stmts[0]?.type === 'return_statement' && stmts[0].firstNamedChild) {
          actual = stmts[0].firstNamedChild;
        }
      }
    }
    expected = params[0];
  } else if (names[0] === 'assert') {
    if (names.length > 1 && !ASSERT_METHODS.has(matcher)) return;
  } else {
    const imported = assertBindings?.get(names[0]!);
    if (imported && ASSERT_METHODS.has(imported) && names.length === 1) {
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
  const left = constant(actual);
  const right = expected && constant(expected);
  const unwrappedActual = unwrap(actual) ?? actual;
  const unwrappedExpected = unwrap(expected);
  const identical =
    (left !== undefined && left === right) ||
    (['identifier', 'member_expression', 'subscript_expression'].includes(unwrappedActual.type) &&
      unwrappedActual.text === unwrappedExpected?.text &&
      !descendants(unwrappedActual, 'call_expression').length);

  const expectedChain = unwrappedExpected?.type === 'call_expression' ? chain(unwrappedExpected).join('.') : '';
  const weak =
    (positive &&
      ['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'toBeInstanceOf', 'toBeTypeOf', 'ok', 'assert'].includes(
        matcher,
      )) ||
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
        (matcher === 'toBeUndefined' && left === 'undefined:undefined'))) ||
    (!positive && (equal || notEqual) && left !== undefined && right !== undefined && left !== right);

  const contradiction =
    positive &&
    ((equal && left !== undefined && right !== undefined && left !== right) ||
      (['ok', 'assert'].includes(matcher) && left === 'false:false'));

  return {
    node: n,
    actual,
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
  let n = statement.firstNamedChild;
  if (n?.type === 'await_expression') n = n.firstNamedChild;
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

function hasDirectReturn(stmt: Node): boolean {
  if (stmt.type === 'return_statement') return true;
  if (FUNCTION_TYPES.has(stmt.type)) return false;
  for (const child of children(stmt)) {
    if (hasDirectReturn(child)) return true;
  }
  return false;
}

function isFailCall(call: Node): boolean {
  return ['fail', 'assert.fail', 'expect.fail', 'expect.unreachable'].includes(
    chain(call).join('.'),
  );
}

function propagates(stmt: Node, error: string, done: boolean): boolean {
  if (stmt.type === 'statement_block' || stmt.type === 'else_clause') {
    const statements = children(stmt);
    if (statements.slice(0, -1).some((s) => hasDirectReturn(s))) return false;
    const last = statements.at(-1);
    return !!last && propagates(last, error, done);
  }
  if (stmt.type === 'if_statement') {
    const yes = field(stmt, 'consequence'),
      no = field(stmt, 'alternative');
    return !!yes && !!no && propagates(yes, error, done) && propagates(no, error, done);
  }
  if (stmt.type === 'throw_statement') {
    // Re-throwing the caught error, a rebound variable, or a wrapped Error({ cause })
    return !!stmt.firstNamedChild;
  }
  const call = directCall(stmt);
  if (call && isFailCall(call)) return true;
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
    const expr = stmt.type === 'expression_statement' ? stmt.firstNamedChild : null;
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

export function silentCatch(
  n: Node,
  callback?: Node,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  const handler = field(n, 'handler');
  if (!handler) return false;
  const body = field(n, 'body')!;
  const caught = field(handler, 'body')!;
  const error = field(handler, 'parameter')?.text ?? '';
  if (propagates(caught, error, callbackHasDone(callback))) return false;
  const calls = descendants(body, 'call_expression');
  const checks = calls.some(
    (c) => assertion(c, assertBindings) || chain(c).join('.') === 'console.assert',
  );
  const last = children(body).at(-1);
  const guard = last && directCall(last);
  if (
    last?.type === 'throw_statement' ||
    (guard && (assertion(guard, assertBindings)?.contradiction || isFailCall(guard)))
  ) {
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
  }
  if (checks || (guard && isFailCall(guard))) return true;
  if (insideLifecycleHook(n)) return false;
  if (isInsideNamedNonTestHelper(n, callback)) return false;
  if (calls.length && calls.every((c) => CLEANUP_METHODS.has(chain(c).at(-1)!))) return false;
  const captured = assignedErrorTarget(caught, error);
  if (hasStrictPostAssertion(n, calls, captured, assertBindings)) return false;
  return true;
}

export function silentPromiseCatch(
  call: Node,
  callback?: Node,
  assertBindings?: ReadonlyMap<string, string>,
): boolean {
  const fn = field(call, 'function');
  if (fn?.type !== 'member_expression' || literal(field(fn, 'property')) !== 'catch') return false;
  const handler = unwrap(args(call)[0]);
  if (!handler || !['arrow_function', 'function_expression'].includes(handler.type)) return false;
  if (insideLifecycleHook(call)) return false;

  // Cleanup calls like unlink(f).catch(() => {}) are legitimate.
  const obj = field(fn, 'object');
  const targetCalls = obj ? descendants(obj, 'call_expression') : [];
  if (obj?.type === 'call_expression') targetCalls.push(obj);
  const hasChecksInChain = targetCalls.some((c) => assertion(c, assertBindings));
  if (
    !hasChecksInChain &&
    targetCalls.length > 0 &&
    targetCalls.every((c) => CLEANUP_METHODS.has(chain(c).at(-1)!))
  )
    return false;
  if (!hasChecksInChain && isInsideNamedNonTestHelper(call, callback)) return false;

  const paramNode = field(handler, 'parameter') ?? children(field(handler, 'parameters'))[0];
  const error = paramNode?.type === 'required_parameter'
    ? (field(paramNode, 'pattern')?.text ?? '')
    : (paramNode?.text ?? '');
  const body = field(handler, 'body');
  if (!body) return false;

  // Expression-bodied arrow: `.catch(e => e)` assigned to a variable asserted strictly later
  if (body.type !== 'statement_block') {
    if (
      body.type === 'call_expression' &&
      (isFailCall(body) ||
        (callbackHasDone(callback) &&
          error &&
          field(body, 'function')?.text === 'done' &&
          args(body)[0]?.text === error))
    )
      return false;
    const directAssert = body.type === 'call_expression' ? assertion(body, assertBindings) : undefined;
    if (
      directAssert &&
      !directAssert.weak &&
      !directAssert.identity &&
      error &&
      (directAssert.target === error || directAssert.target.startsWith(error + '.'))
    )
      return false;
    if (error && body.text === error) {
      // Check if assigned like `const err = await run().catch(e => e); expect(err.code).toBe(403);`
      let stmt: Node | null = call.parent;
      while (stmt && !['variable_declaration', 'lexical_declaration', 'expression_statement'].includes(stmt.type)) {
        stmt = stmt.parent;
      }
      if (stmt) {
        const decl = descendants(stmt, 'variable_declarator')[0];
        const assignedName = decl ? field(decl, 'name')?.text : undefined;
        if (assignedName && hasStrictPostAssertion(stmt, targetCalls, assignedName, assertBindings))
          return false;
      }
    }
    return true;
  }

  if (propagates(body, error, callbackHasDone(callback))) return false;
  if (
    error &&
    children(body).some((stmt) => {
      const c = directCall(stmt);
      const a = c && assertion(c, assertBindings);
      return a && !a.weak && !a.identity && (a.target === error || a.target.startsWith(error + '.'));
    })
  )
    return false;
  const captured = assignedErrorTarget(body, error);
  let anchor: Node | null = call;
  while (anchor && anchor.parent && anchor.parent.type !== 'statement_block') {
    anchor = anchor.parent;
  }
  if (anchor && hasStrictPostAssertion(anchor, targetCalls, captured, assertBindings)) return false;
  return true;
}
