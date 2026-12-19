import { lstatSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, isAbsolute } from 'node:path';
import { classify, dependencies, isSource, moduleKey } from '@falsum/core';
import { blobs, git, paths } from './git.ts';
import { grammars } from './grammars.ts';

const lockfiles = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
]);
function testAsset(file: string): boolean {
  const name = basename(file);
  return (
    classify(file) === 'test' ||
    file.endsWith('.snap') ||
    file
      .split('/')
      .some((p) =>
        ['__tests__', '__snapshots__', 'test', 'tests', '__mocks__', 'e2e'].includes(p),
      ) ||
    name === '.npmrc' ||
    name.startsWith('.yarnrc') ||
    ['vitest.config.', 'jest.config.', 'playwright.config.', 'vite.config.'].some((prefix) =>
      name.startsWith(prefix),
    ) ||
    (name.startsWith('tsconfig') && name.endsWith('.json'))
  );
}

function helperPath(file: string) {
  return moduleKey(file)
    .toLowerCase()
    .split('/')
    .some(
      (name) =>
        [
          'helpers',
          'helper',
          'test-utils',
          'test-helpers',
          'testhelpers',
          'testutils',
          'fixtures',
          '__fixtures__',
          'test-support',
        ].includes(name) ||
        name.endsWith('.helper') ||
        name.endsWith('.helpers'),
    );
}

// A relative import alone cannot distinguish a helper from the implementation.
// Use the base tree for both import resolution and the assertion evidence.
async function localHelpers(
  cwd: string,
  ancestor: string,
  tests: string[],
  touched: string[],
  base: Set<string>,
) {
  const candidates = touched.filter((path) => isSource(path) && !testAsset(path));
  if (!candidates.length) return [];
  const languages = await grammars();
  const scan = (files: string[]) =>
    dependencies(languages, [], { old: blobs(cwd, ancestor, files), new: new Map() });
  const imports = scan(tests).old;
  const local = candidates.filter((path) => imports.has(moduleKey(path)));
  const assertions = scan(local.filter((path) => base.has(path))).assertionModules;
  return local.filter((path) => assertions.has(path) || helperPath(path));
}

function patchScripts(
  dir: string,
  ancestor: string,
  tip: string,
  base: Set<string>,
  manifests: string[],
) {
  const previous = blobs(
    dir,
    ancestor,
    manifests.filter((p) => base.has(p)),
  );
  const current = blobs(dir, tip, manifests);
  for (const [file, text] of current) {
    const original = JSON.parse(previous.get(file) ?? '{}');
    const manifest = JSON.parse(text);
    if (JSON.stringify(manifest.scripts) === JSON.stringify(original.scripts)) continue;
    manifest.scripts = original.scripts;
    const path = join(dir, file);
    if (!lstatSync(path).isFile()) throw new Error('Expected regular package manifest: ' + file);
    unlinkSync(path);
    writeFileSync(path, JSON.stringify(manifest), { flag: 'wx' });
  }
}

function mount(dir: string, root: string, manifest: string, links: string[]) {
  const folder = dirname(manifest);
  const source = join(root, folder, 'node_modules');
  const dest = join(dir, folder, 'node_modules');
  if (!lstatSync(source, { throwIfNoEntry: false })) return;
  const delta = relative(root, realpathSync(join(root, folder)));
  if (isAbsolute(delta) || delta.split(/[\\/]/).includes('..'))
    throw new Error('Workspace escapes dependency root: ' + folder);
  if (!lstatSync(join(dir, folder), { throwIfNoEntry: false })?.isDirectory())
    throw new Error('Unsafe workspace path: ' + folder);
  if (lstatSync(dest, { throwIfNoEntry: false }))
    throw new Error('Unexpected tracked node_modules at ' + folder);
  symlinkSync(realpathSync(source), dest, process.platform === 'win32' ? 'junction' : 'dir');
  links.push(dest);
}

export async function restore(
  dir: string,
  ancestor: string,
  tip: string,
  basePaths: string[],
  tests: string[],
  dependencyRoot: string,
  links: string[],
) {
  const base = new Set(basePaths);
  const head = paths(dir, tip);
  const touched = git(dir, ['diff', '--no-renames', '--name-only', '-z', ancestor, tip, '--'])
    .split('\0')
    .filter(Boolean);
  const restore = new Set(
    touched.filter((f) => testAsset(f) || (basename(f) === 'package.json' && !head.includes(f))),
  );
  for (const helper of await localHelpers(dir, ancestor, tests, touched, base)) restore.add(helper);
  if (restore.size)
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
      [...restore].join('\0') + '\0',
    );
  const manifests = head.filter((p) => basename(p) === 'package.json' && !restore.has(p));
  const changed = new Set(touched);
  patchScripts(
    dir,
    ancestor,
    tip,
    base,
    manifests.filter((p) => changed.has(p)),
  );
  if (touched.some((p) => lockfiles.has(basename(p)))) return;
  const root = realpathSync(dependencyRoot);
  for (const path of new Set(['package.json', ...manifests])) mount(dir, root, path, links);
}
