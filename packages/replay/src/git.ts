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
  return git(cwd, ['ls-tree', '-rz', '--name-only', '--end-of-options', ref])
    .split('\0')
    .filter(Boolean);
}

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
