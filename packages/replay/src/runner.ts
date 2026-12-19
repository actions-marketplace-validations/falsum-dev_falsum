import { execFileSync, spawn } from 'node:child_process';
import { dirname, join } from 'node:path';

export interface Result {
  verdict: 'PASS' | 'CONTRACT_DRIFT' | 'INFRA_ERROR';
  reason: string;
}

export function infra(reason: unknown): Result {
  return {
    verdict: 'INFRA_ERROR',
    reason: reason instanceof Error ? reason.message : String(reason),
  };
}

const win = process.platform === 'win32';

function terminate(pid: number) {
  try {
    if (win)
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already exited */
    }
  }
}

function classifyExit(code: number | null, signal: NodeJS.Signals | null, output: string): Result {
  if (signal || code === null) return infra('Runner terminated by ' + String(signal));
  const text = output.replaceAll(/\x1b\[[0-9;]*m/g, '');
  if (
    /^1\.\.0$|no tests (found|were run)|no test files found|\btests\s+0\b|\bpass\s+0\b|\b0 passed\b/im.test(
      text,
    ) &&
    code === 0
  )
    return infra('No passing base tests');
  if (code === 0) {
    if (!/(?:\bpass\s+[1-9]|\b[1-9]\d* (?:passed|passing)\b|^PASS\s)/im.test(text))
      return infra('No recognized passing test report');
    return { verdict: 'PASS', reason: 'Base tests passed' };
  }
  const assertion = text
    .split('\n')
    .find((s) => /ERR_ASSERTION|AssertionError|expect\(received\)|Expected values to be/.test(s));
  if (
    code === 1 &&
    assertion &&
    /not ok |✖|\bFAIL\b|\b[1-9]\d* (failed|failing)\b/i.test(text) &&
    !/MODULE_NOT_FOUND|SyntaxError:|ERR_MODULE_|ERR_TEST_FAILURE.*signal|Test timed out|testTimeoutFailure|hookFailed|uncaughtException/i.test(
      text,
    )
  ) {
    return {
      verdict: 'CONTRACT_DRIFT',
      reason: 'Base assertion failed: ' + assertion.trim().slice(0, 240),
    };
  }
  return infra('Runner exited ' + code + ': ' + text.trim().slice(-400));
}

export async function run(
  cwd: string,
  command: readonly string[],
  timeoutMs: number,
): Promise<Result> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
    return infra('Invalid timeout');
  let [exe, ...args] = command;
  if (!exe) return infra('Empty test command');
  if (
    (exe === process.execPath || exe === 'node') &&
    args.includes('--test') &&
    !args.some((s) => s.startsWith('--test-reporter'))
  ) {
    args.splice(args.indexOf('--test') + 1, 0, '--test-reporter=tap');
  }
  if (exe === 'npm') {
    const cli =
      process.env.npm_execpath ??
      join(
        dirname(process.execPath),
        win ? 'node_modules' : '../lib/node_modules',
        'npm/bin/npm-cli.js',
      );
    exe = process.execPath;
    args.unshift(cli);
  }
  const env = { ...process.env, CI: '1', NO_COLOR: '1' };
  Reflect.deleteProperty(env, 'NODE_TEST_CONTEXT');
  return new Promise<Result>((resolve) => {
    const child = spawn(exe, args, {
      cwd,
      env,
      detached: !win,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-1024 * 1024);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) terminate(child.pid);
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill('SIGKILL');
      resolve(infra('Runner timeout after ' + timeoutMs + 'ms'));
    }, timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      resolve(infra(error));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (!timedOut) resolve(classifyExit(code, signal, output));
    });
  });
}
