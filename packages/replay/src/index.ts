import { lstatSync, mkdtempSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classify } from '@falsum/core';
import { git, paths, revisions } from './git.ts';
import { restore } from './restore.ts';
import { infra, run, type Result } from './runner.ts';

export { git, paths, revisions };
export { blobs } from './git.ts';
export { grammars } from './grammars.ts';
export type { Result };

export interface ReplayOptions {
  cwd: string;
  base: string;
  head?: string;
  dependencyRoot?: string;
  command?: readonly string[];
  timeoutMs?: number;
}

function canonical(path: string) {
  const full = lstatSync(path, { throwIfNoEntry: false }) ? realpathSync(path) : resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

function registered(cwd: string, dir: string) {
  return git(cwd, ['worktree', 'list', '--porcelain', '-z'])
    .split('\0')
    .some((entry) => entry.startsWith('worktree ') && canonical(entry.slice(9)) === canonical(dir));
}

function cleanup(cwd: string, temp: string, links: string[], attached: boolean) {
  const dir = join(temp, 'tree');
  // Never ask Git or recursive deletion to walk a borrowed dependency tree.
  for (const link of links.reverse()) {
    const stat = lstatSync(link, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) unlinkSync(link);
  }
  const remove = { recursive: true, force: true, maxRetries: 6, retryDelay: 150 };
  try {
    if (attached || registered(cwd, dir)) {
      try {
        git(cwd, ['worktree', 'remove', '--force', dir]);
      } catch {
        rmSync(dir, remove);
        try {
          git(cwd, ['worktree', 'remove', '--force', '--force', dir]);
        } catch {
          // Git prune has repository-wide scope. Never prune another stale worktree.
          if (!registered(cwd, dir)) return;
          const pending = git(cwd, ['worktree', 'prune', '--expire=now', '--dry-run', '--verbose'])
            .trim()
            .split('\n');
          if (pending.length !== 1)
            throw new Error('Cannot safely prune temporary worktree ' + dir);
          git(cwd, ['worktree', 'prune', '--expire=now']);
          if (registered(cwd, dir)) throw new Error('Cannot unregister temporary worktree ' + dir);
        }
      }
    }
  } finally {
    rmSync(temp, remove);
  }
}

export async function replay(options: ReplayOptions): Promise<Result> {
  const { base, head, timeoutMs = 30000, command = ['npm', 'test'] } = options;
  const links: string[] = [];
  try {
    const cwd = realpathSync(options.cwd);
    const { ancestor, tip } = revisions(cwd, base, head);
    const basePaths = paths(cwd, ancestor);
    const tests = basePaths.filter((p) => classify(p) === 'test');
    if (!tests.length) return { verdict: 'SKIPPED', reason: 'No tests at merge base' };
    if (['npm', 'npm.cmd'].includes(command[0] ?? '') && command[1] === 'test') {
      const pkg = JSON.parse(git(cwd, ['show', ancestor + ':package.json']));
      if (typeof pkg.scripts?.test !== 'string' || !pkg.scripts.test.trim())
        throw new Error('Missing npm test script at merge base');
    }
    const temp = mkdtempSync(join(realpathSync(tmpdir()), 'falsum-replay-'));
    const dir = join(temp, 'tree');
    let attached = false;
    try {
      git(cwd, ['worktree', 'add', '--detach', dir, tip]);
      attached = true;
      await restore(dir, ancestor, tip, basePaths, tests, options.dependencyRoot ?? cwd, links);
      return await run(dir, command, timeoutMs);
    } finally {
      cleanup(cwd, temp, links, attached);
    }
  } catch (error) {
    return infra(error);
  }
}
