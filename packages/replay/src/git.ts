import { execFileSync } from 'node:child_process';

export function git(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', ['--no-pager', '--literal-pathspecs', ...args], {
    cwd,
    input,
    encoding: 'utf8',
    stdio: 'pipe',
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function revisions(cwd: string, base: string, head = 'HEAD') {
  function commit(ref: string) {
    return git(cwd, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim();
  }
  const tip = commit(head);
  const ancestor = git(cwd, ['merge-base', commit(base), tip]).trim();
  if (!ancestor) throw new Error('No merge base');
  return { ancestor, tip };
}

export function paths(cwd: string, ref: string) {
  return git(cwd, ['ls-tree', '-rz', '--name-only', ref]).split('\0').filter(Boolean);
}
