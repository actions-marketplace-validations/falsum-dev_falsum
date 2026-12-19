import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

export interface Result {
  verdict: 'PASS' | 'CONTRACT_DRIFT' | 'INFRA_ERROR' | 'SKIPPED';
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
      execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(pid), '/T', '/F'],
        { stdio: 'ignore', windowsHide: true, timeout: 2000 },
      );
    else process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already exited */
    }
  }
}

// Resolve the target of npm, pnpm and Corepack shims. No command interpreter
// ever receives user-supplied argv. Unknown batch programs fail closed.
function shimTarget(path: string): string {
  const content = readFileSync(path, 'utf8');
  for (const [, tail] of content.matchAll(/"(?:%~dp0|%dp0%)([^"%\r\n]+)"\s+%\*/gi)) {
    const script = resolve(dirname(path), tail!.replace(/^[\\/]+/, ''));
    if (existsSync(script) && !/\.(?:exe|cmd|bat|ps1)$/i.test(script)) return script;
  }
  throw new Error('Cannot resolve JS entry point from ' + path);
}

function resolveCommand(cwd: string, exe: string, args: string[]) {
  const name = basename(exe).replace(/\.cmd$/i, '');
  const bare = name === exe || exe === name + '.cmd';
  const js = (script: string) => ({ file: process.execPath, args: [script, ...args] });
  if (bare && (name === 'npm' || name === 'npx')) {
    const bundled = join(
      dirname(process.execPath),
      win ? 'node_modules' : '../lib/node_modules',
      'npm/bin/' + name + '-cli.js',
    );
    if (existsSync(bundled)) return js(bundled);
  }
  if (!bare) {
    const path = resolve(cwd, exe);
    if (win && path.endsWith('.cmd')) return js(shimTarget(path));
    if (win && existsSync(path + '.cmd')) return js(shimTarget(path + '.cmd'));
    return { file: path, args };
  }
  const directories = [
    join(cwd, 'node_modules', '.bin'),
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
  ];
  for (const dir of directories) {
    const path = resolve(cwd, dir, name);
    if (!win && existsSync(path)) return { file: path, args };
    if (win && existsSync(path + '.exe')) return { file: path + '.exe', args };
    if (win && existsSync(path + '.cmd')) return js(shimTarget(path + '.cmd'));
  }
  return { file: exe, args };
}

// Extract evidence incrementally. Only the diagnostic tail is bounded, so a
// verbose passing test cannot evict the first assertion failure.
class Report {
  passed = false;
  failed = false;
  empty = false;
  fault = false;
  failure = '';
  tail = '';

  line(raw: string) {
    const s = raw.replaceAll(/\x1b\[[0-9;]*m/g, '').trim();
    this.tail = (this.tail + '\n' + s).slice(-600);
    if (
      /^(?:#|ℹ) pass [1-9]\d*$|^(?:Tests?:?\s+)?(?:.*[,|]\s*)?[1-9]\d* (?:passed|passing)\b/i.test(
        s,
      )
    )
      this.passed = true;
    if (
      /^1\.\.0$|^(?:#|ℹ) (tests|pass) 0$|^No test (files|suites) found|^No tests (found|were run)/i.test(
        s,
      )
    )
      this.empty = true;
    if (/^(?:not ok \d+|✖ |FAIL\s|× |❯ |Tests?:?\s+[1-9]\d* failed|[1-9]\d* failing)/.test(s))
      this.failed = true;
    if (
      /^failureType: ['"](?:testTimeoutFailure|hookFailed|uncaughtException|cancelledByParent|unhandledRejection)|^code: ['"](?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)|^name: ['"]SyntaxError/.test(
        s,
      )
    )
      this.fault = true;
    if (
      /^(?:code: ['"]ERR_ASSERTION|name: ['"](?:TypeError|ReferenceError|AssertionError)|(?:TypeError|ReferenceError|AssertionError)(?:\s+\[.*?\])?:|expect\(received\)|(?:# )?SyntaxError: .*does not provide an export named)/.test(
        s,
      )
    )
      this.failure ||= s.slice(0, 240);
  }
}

function classifyExit(code: number | null, signal: NodeJS.Signals | null, report: Report): Result {
  if (signal || code === null) return infra('Runner terminated by ' + String(signal));
  if (code === 0) {
    if (report.empty || !report.passed || report.fault || report.failed)
      return infra('No clean passing base test report');
    return { verdict: 'PASS', reason: 'Base tests passed' };
  }
  if (code === 1 && report.failed && report.failure && !report.fault) {
    return { verdict: 'CONTRACT_DRIFT', reason: 'Base test failed: ' + report.failure };
  }
  return infra('Runner exited ' + code + ': ' + report.tail.trim());
}

function capture(stream: Readable, report: Report) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  stream.on('data', (chunk: Buffer) => {
    const lines = (buffer + decoder.write(chunk)).split('\n');
    buffer = lines.pop()!.slice(0, 8192);
    for (const line of lines) report.line(line.slice(0, 8192));
  });
  stream.on('end', () => report.line(buffer + decoder.end()));
}

export async function run(
  cwd: string,
  command: readonly string[],
  timeoutMs: number,
): Promise<Result> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
    return infra('Invalid timeout');
  const [exe, ...args] = command;
  if (!exe) return infra('Empty test command');
  if (
    (exe === process.execPath || exe === 'node') &&
    args.includes('--test') &&
    !args.some((s) => s.startsWith('--test-reporter'))
  ) {
    args.splice(args.indexOf('--test') + 1, 0, '--test-reporter=tap');
  }
  const resolved = resolveCommand(cwd, exe, args);
  const env = { ...process.env, CI: '1', NO_COLOR: '1' };
  Reflect.deleteProperty(env, 'NODE_TEST_CONTEXT');
  return new Promise<Result>((finish) => {
    const child = spawn(resolved.file, resolved.args, {
      cwd,
      env,
      detached: !win,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const report = new Report();
    capture(child.stdout, report);
    capture(child.stderr, report);
    const timeout = infra('Runner timeout after ' + timeoutMs + 'ms');
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish(timeout);
      }, 2000);
      if (child.pid) terminate(child.pid);
    }, timeoutMs);
    child.once('error', (error) => {
      if (!grace) {
        clearTimeout(timer);
        finish(infra(error));
      }
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(grace);
      finish(grace ? timeout : classifyExit(code, signal, report));
    });
  });
}
