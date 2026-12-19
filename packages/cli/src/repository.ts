import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { git, revisions } from '@falsum/replay';

// Read NUL-delimited batches. Git sizes are bytes, so decode only after
// slicing the Buffer. Source offsets in the parser stay in UTF-16.
export function blobs(cwd: string, ref: string, files: string[]) {
  const result = new Map<string, string>();
  if (!files.length) return result;
  const data = execFileSync('git', ['cat-file', '--batch', '-Z'], {
    cwd,
    windowsHide: true,
    stdio: 'pipe',
    timeout: 30000,
    maxBuffer: 128 * 1024 * 1024,
    input: files.map((p) => ref + ':' + p + '\0').join(''),
  });
  let offset = 0;
  const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  for (const path of files) {
    const headerEnd = data.indexOf(0, offset);
    const [, type, length] = data.toString('utf8', offset, headerEnd).split(' ');
    const start = headerEnd + 1,
      end = start + Number(length);
    if (headerEnd < 0 || type !== 'blob' || !Number.isSafeInteger(end) || data[end] !== 0)
      throw new Error('Missing or invalid blob: ' + path);
    result.set(path, decoder.decode(data.subarray(start, end)));
    offset = end + 1;
  }
  return result;
}

export interface Revision {
  cwd: string;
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
    return await run({ cwd: temp, ancestor: refs.ancestor, tip });
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
