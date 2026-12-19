import { posix } from 'node:path';
import { parse } from 'smol-toml';
import {
  analyze,
  classify,
  dependencies,
  isSource,
  moduleKey,
  parseDiff,
  type Receipt,
} from '@falsum/core';
import { blobs, git, grammars, paths, replay } from '@falsum/replay';
import type { Revision } from './repository.ts';

function policy(text: string) {
  const data = parse(text);
  for (const key of Object.keys(data))
    if (!['ignore', 'replay', 'command', 'timeoutMs'].includes(key))
      throw new Error('Unknown .falsum.toml option: ' + key);
  const { ignore = [], replay = true, command = ['npm', 'test'], timeoutMs = 30000 } = data;
  function strings(value: unknown): value is string[] {
    return (
      Array.isArray(value) &&
      value.every((x) => typeof x === 'string' && x.length > 0 && !x.includes('\0'))
    );
  }
  if (
    !strings(ignore) ||
    typeof replay !== 'boolean' ||
    !strings(command) ||
    !command.length ||
    typeof timeoutMs !== 'number' ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw new Error('Invalid .falsum.toml policy');
  return { ignore, replay, command, timeoutMs };
}

export async function check(
  { cwd, ancestor, tip, dependencyRoot = cwd }: Revision,
  noReplay: boolean,
): Promise<Receipt> {
  const basePaths = paths(cwd, ancestor);
  const config = '.falsum.toml';
  const pinned = policy(
    basePaths.includes(config) ? blobs(cwd, ancestor, [config]).get(config)! : '',
  );
  const patch = git(cwd, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '-M',
    '-C',
    ancestor,
    tip,
    '--',
  ]);
  const ignored = (path: string) =>
    path !== config && pinned.ignore.some((glob) => posix.matchesGlob(path, glob));
  const changes = parseDiff(patch).filter((f) => !ignored(f.path) || !ignored(f.oldPath));
  const sources = { old: new Map<string, string>(), new: new Map<string, string>() };
  const sides = ['old', 'new'] as const;
  for (const side of sides) {
    const old = side === 'old';
    const names = changes
      .filter((f) => f.status !== (old ? 'added' : 'removed'))
      .map((f) => (old ? f.oldPath : f.path))
      .filter((p) => isSource(p) || classify(p) === 'ci');
    sources[side] = blobs(cwd, old ? ancestor : tip, names);
  }
  const languages = await grammars();
  const imports = dependencies(languages, changes, sources);
  // Only an edit to an exported assertion helper needs a reverse lookup.
  // Unchanged tests use identical blobs on both sides.
  if (imports.checkCallers) {
    const touched = new Set(changes.flatMap((f) => [f.path, f.oldPath]));
    const unchanged = basePaths.filter(
      (p) => classify(p) === 'test' && !ignored(p) && !touched.has(p),
    );
    for (const [path, blob] of blobs(cwd, ancestor, unchanged)) {
      sources.old.set(path, blob);
      sources.new.set(path, blob);
    }
  }
  for (const side of sides) {
    if (!imports[side].size) continue;
    const old = side === 'old';
    const helpers = (old ? basePaths : paths(cwd, tip)).filter(
      (path) =>
        isSource(path) &&
        !ignored(path) &&
        !sources[side].has(path) &&
        imports[side].has(moduleKey(path)),
    );
    for (const [path, blob] of blobs(cwd, old ? ancestor : tip, helpers))
      sources[side].set(path, blob);
  }
  const result = analyze(languages, changes, sources);
  if (result.verdict !== 'PASS' || noReplay || !pinned.replay) return result;
  const outcome = await replay({
    cwd,
    dependencyRoot,
    base: ancestor,
    head: tip,
    command: pinned.command,
    timeoutMs: pinned.timeoutMs,
  });
  result.replay = outcome;
  if (outcome.verdict === 'INFRA_ERROR') {
    result.verdict = 'INFRA_ERROR';
    result.errors.push(outcome.reason);
  } else if (outcome.verdict === 'CONTRACT_DRIFT') result.verdict = 'BLOCK';
  return result;
}
