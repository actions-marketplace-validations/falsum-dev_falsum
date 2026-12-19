import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classify } from '@falsum/core';
import { git, paths, revisions } from './git.ts';
import { infra, run, type Result } from './runner.ts';

export { git, paths, revisions };
export type { Result };

export interface ReplayOptions {
  cwd: string;
  base: string;
  head?: string;
  command?: readonly string[];
  timeoutMs?: number;
}

function testAsset(file: string): boolean {
  return (
    classify(file) === 'test' ||
    file.endsWith('.snap') ||
    file
      .split('/')
      .some((p) => ['__tests__', '__snapshots__', 'test', 'tests', '__mocks__'].includes(p))
  );
}

function restoreTests(dir: string, ancestor: string, tip: string, npm: boolean) {
  const base = paths(dir, ancestor);
  if (!base.some((p) => classify(p) === 'test'))
    throw new Error('Merge base contains no test files');
  const files = new Set([...base, ...paths(dir, tip)].filter(testAsset));
  // NUL-delimited literal pathspecs handle spaces, wildcards and long argument lists.
  git(
    dir,
    [
      'restore',
      '--source=' + ancestor,
      '--staged',
      '--worktree',
      '--pathspec-from-file=-',
      '--pathspec-file-nul',
    ],
    [...files].join('\0') + '\0',
  );
  if (npm) {
    const original = JSON.parse(git(dir, ['show', ancestor + ':package.json']));
    const current = JSON.parse(git(dir, ['show', tip + ':package.json']));
    if (typeof original.scripts?.test !== 'string')
      throw new Error('Missing npm test script at merge base');
    current.scripts = original.scripts;
    const path = join(dir, 'package.json');
    // Avoid following a PR-controlled symlink. Keep HEAD module resolution and exports.
    unlinkSync(path);
    writeFileSync(path, JSON.stringify(current), { flag: 'wx' });
  }
}

export async function replay(options: ReplayOptions): Promise<Result> {
  const { cwd, base, head, timeoutMs = 30000, command = ['npm', 'test'] } = options;
  let result: Result;
  let temp: string | undefined;
  let attached = false;
  try {
    const { ancestor, tip } = revisions(cwd, base, head);
    temp = mkdtempSync(join(tmpdir(), 'falsum-replay-'));
    const dir = join(temp, 'tree');
    git(cwd, ['worktree', 'add', '--detach', dir, tip]);
    attached = true;
    restoreTests(dir, ancestor, tip, command[0] === 'npm');
    result = await run(dir, command, timeoutMs);
  } catch (error) {
    result = infra(error);
  } finally {
    if (temp) {
      const dir = join(temp, 'tree');
      try {
        if (
          attached ||
          git(cwd, ['worktree', 'list', '--porcelain', '-z'])
            .split('\0')
            .some(
              (entry) => entry.startsWith('worktree ') && resolve(entry.slice(9)) === resolve(dir),
            )
        ) {
          try {
            git(cwd, ['worktree', 'remove', '--force', dir]);
          } catch {
            rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
            git(cwd, ['worktree', 'remove', '--force', '--force', dir]);
          }
        }
      } catch (error) {
        result = infra(error);
      } finally {
        try {
          rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
        } catch (error) {
          result = infra(error);
        }
      }
    }
  }
  return result;
}
