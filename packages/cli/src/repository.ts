import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { git, revisions } from '@falsum/replay';

export interface Revision {
  cwd: string;
  dependencyRoot?: string;
  ancestor: string;
  tip: string;
}

export async function withRevision<T>(
  base: string,
  hook: boolean,
  run: (revision: Revision) => Promise<T>,
): Promise<T> {
  const cwd = git(process.cwd(), ['rev-parse', '--show-toplevel']).trimEnd();
  const refs = revisions(cwd, base);
  if (
    !hook ||
    !git(cwd, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=normal'])
  ) {
    return run({ cwd, ...refs });
  }
  if (git(cwd, ['ls-files', '-u', '-z'])) throw new Error('Unresolved index conflicts');
  // Build the hook snapshot only in a temporary Git database. Alternates
  // provide read access to committed blobs without copying the repository.
  const temp = mkdtempSync(join(tmpdir(), 'falsum-hook-'));
  try {
    const objects = resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'objects']).trimEnd());
    const format = git(cwd, ['rev-parse', '--show-object-format']).trim();
    git(temp, ['init', '--bare', '--object-format=' + format]);
    writeFileSync(
      join(temp, 'objects', 'info', 'alternates'),
      objects.replaceAll('\\', '/') + '\n',
    );
    const local = ['--git-dir=' + temp, '--work-tree=' + cwd];
    git(cwd, [...local, 'read-tree', refs.tip]);
    git(cwd, [...local, 'add', '-A', '--', '.']);
    const tree = git(temp, ['write-tree']).trim();
    const tip = git(temp, [
      '-c',
      'user.name=Falsum',
      '-c',
      'user.email=hook@example.invalid',
      'commit-tree',
      tree,
      '-p',
      refs.tip,
      '-m',
      'Hook snapshot',
    ]).trim();
    return await run({ cwd: temp, dependencyRoot: cwd, ancestor: refs.ancestor, tip });
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
