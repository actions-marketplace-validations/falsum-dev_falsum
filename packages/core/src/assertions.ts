import type { Node } from 'web-tree-sitter';
import { args, chain, children, descendants, field, literal } from './ast.ts';

export interface Assertion {
  node: Node;
  actual: Node;
  target: string;
  matcher: string;
  weak: boolean;
  identity: boolean;
  contradiction: boolean;
}

function constant(n: Node): string | undefined {
  if (n.type === 'number') return 'number:' + Number(n.text.replaceAll('_', ''));
  if (['true', 'false', 'null', 'string'].includes(n.type)) return n.type + ':' + literal(n);
}

export function assertion(n: Node): Assertion | undefined {
  const names = chain(n);
  const matcher = names.at(-1)!;
  const params = args(n);
  let actual = params[0];
  let expected = params[1];
  if (names[0] === 'expect') {
    let inner = field(n, 'function');
    while (inner?.type === 'member_expression') inner = field(inner, 'object');
    if (inner?.type !== 'call_expression' || field(inner, 'function')?.text !== 'expect') return;
    actual = args(inner)[0];
    expected = params[0];
  } else if (
    names[0] !== 'assert' &&
    !['strictEqual', 'deepStrictEqual', 'deepEqual'].includes(names[0]!)
  )
    return;
  if (!actual) return;
  const equal = [
    'toBe',
    'toEqual',
    'toStrictEqual',
    'equal',
    'strictEqual',
    'deepEqual',
    'deepStrictEqual',
    'equals',
  ].includes(matcher);
  const positive = !names.includes('not');
  const left = constant(actual);
  const right = expected && constant(expected);
  const identical =
    (left !== undefined && left === right) ||
    (['identifier', 'member_expression', 'subscript_expression'].includes(actual.type) &&
      actual.text === expected?.text &&
      !descendants(actual, 'call_expression').length);
  const weak =
    ['toBeDefined', 'toBeTruthy', 'toBeFalsy', 'toBeInstanceOf', 'ok', 'assert'].includes(
      matcher,
    ) ||
    (expected?.type === 'call_expression' &&
      ['expect.anything', 'expect.any'].includes(chain(expected).join('.')));
  return {
    node: n,
    actual,
    target: chain(actual).join('.'),
    matcher,
    weak,
    identity:
      positive &&
      ((equal && identical) ||
        (['ok', 'assert', 'toBeTruthy'].includes(matcher) && actual.type === 'true')),
    contradiction: positive && equal && left !== undefined && right !== undefined && left !== right,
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

function propagates(stmt: Node, error: string, done: boolean): boolean {
  if (!error) return false;
  if (stmt.type === 'statement_block' || stmt.type === 'else_clause') {
    const statements = children(stmt);
    if (
      statements
        .slice(0, -1)
        .some((s) => s.type === 'return_statement' || descendants(s, 'return_statement').length)
    )
      return false;
    const last = statements.at(-1);
    return !!last && propagates(last, error, done);
  }
  if (stmt.type === 'if_statement') {
    const yes = field(stmt, 'consequence'),
      no = field(stmt, 'alternative');
    return !!yes && !!no && propagates(yes, error, done) && propagates(no, error, done);
  }
  if (stmt.type === 'throw_statement') return stmt.firstNamedChild?.text === error;
  const call = directCall(stmt);
  return (
    done && !!call && field(call, 'function')?.text === 'done' && args(call)[0]?.text === error
  );
}

export function silentCatch(n: Node, callback?: Node): boolean {
  const handler = field(n, 'handler');
  if (!handler) return false;
  const body = field(n, 'body')!;
  const caught = field(handler, 'body')!;
  const error = field(handler, 'parameter')?.text ?? '';
  if (propagates(caught, error, callbackHasDone(callback))) return false;
  const calls = descendants(body, 'call_expression');
  const checks = calls.some((c) => assertion(c) || chain(c).join('.') === 'console.assert');
  const last = children(body).at(-1);
  const guard = last && directCall(last);
  if (
    last?.type === 'throw_statement' ||
    (guard &&
      (assertion(guard)?.contradiction ||
        ['fail', 'assert.fail', 'expect.fail'].includes(chain(guard).join('.'))))
  ) {
    if (
      error &&
      children(caught).some((stmt) => {
        const call = directCall(stmt);
        const a = call && assertion(call);
        return a && !a.identity && (a.target === error || a.target.startsWith(error + '.'));
      })
    )
      return false;
  }
  if (checks || (guard && chain(guard).at(-1) === 'fail')) return true;
  for (let parent = n.parent; parent; parent = parent.parent) {
    if (
      parent.type === 'call_expression' &&
      ['beforeEach', 'beforeAll', 'afterEach', 'afterAll'].includes(chain(parent).at(-1)!)
    )
      return false;
  }
  if (
    calls.length &&
    calls.every((c) =>
      ['rm', 'rmSync', 'unlink', 'unlinkSync', 'rmdir', 'close', 'cleanup', 'dispose'].includes(
        chain(c).at(-1)!,
      ),
    )
  )
    return false;
  let next = n.nextNamedSibling;
  while (next?.type === 'comment') next = next.nextNamedSibling;
  const post = next && directCall(next);
  const check = post && assertion(post);
  if (check && !check.weak && !check.identity) {
    const target = check.target.toLowerCase();
    const failure = ['fail', 'error', 'reject', 'catch', 'threw', 'thrown'].some((p) =>
      target.includes(p),
    );
    const receiver = chain(check.actual)[0];
    if (
      failure &&
      (calls.some((c) => chain(c)[0] === receiver) ||
        descendants(n, 'identifier').some((id) => id.text === receiver))
    )
      return false;
  }
  return true;
}
