import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths, replay } from '../src/index.ts';
import { canary, contract, prod } from './repo.ts';

const node = [process.execPath, '--test'];
function install(cwd: string, name: string, value: string) {
  const root = join(cwd, 'node_modules', name);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name, type: 'module', exports: './index.js' }),
  );
  writeFileSync(join(root, 'index.js'), value);
  return join(root, 'index.js');
}

test('root and nested dependency packages load only with unchanged locks, survive cleanup', async (t) => {
  const repo = canary(t, {
    '.gitignore': 'node_modules/\n',
    'packages/a/sub/package.json': '{"type":"module"}',
    'packages/a/sub/dep.test.js':
      "import {test} from 'node:test'; import assert from 'node:assert/strict'; import root from 'root-canary'; import local from 'local-canary'; test('пакеты — 🚀',()=>assert.equal(root+local,403));",
    'package-lock.json': '{}',
  });
  const root = install(repo.cwd, 'root-canary', 'export default 400;');
  const local = install(join(repo.cwd, 'packages/a/sub'), 'local-canary', 'export default 3;');
  const list = () => repo.git('worktree', 'list', '--porcelain');
  for (const status of [403, 200]) {
    repo.commit({ 'status.js': prod(status) + '// edit' });
    const before = list();
    const result = await replay({ ...repo, command: node });
    assert.equal(result.verdict, status === 403 ? 'PASS' : 'CONTRACT_DRIFT', result.reason);
    assert.equal(list(), before);
    assert.equal(readFileSync(root, 'utf8'), 'export default 400;');
    assert.equal(readFileSync(local, 'utf8'), 'export default 3;');
  }
  for (const lock of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock']) {
    repo.commit({ [lock]: '{"lockfileVersion":3}', 'status.js': prod(403) });
    const before = list();
    const r = await replay({ ...repo, command: node });
    assert.equal(r.verdict, 'INFRA_ERROR', lock + ' ' + r.reason);
    assert.equal(list(), before);
    repo.git('branch', '-f', 'main', 'HEAD');
  }
});

test('pin config, E2E fixtures and workspace scripts while keeping HEAD production exports', async (t) => {
  const configs = [
    '.npmrc',
    '.yarnrc',
    '.yarnrc.yml',
    'vitest.config.mts',
    'jest.config.js',
    'playwright.config.ts',
    'tsconfig.base.json',
    'packages/app/tsconfig.json',
    'e2e/data.txt',
  ];
  const added = configs.map((p) => 'packages/other/' + p);
  const manifest = (script: string, version: number) =>
    JSON.stringify({ type: 'module', version: String(version), scripts: { test: script } });
  const testFiles = `
    import assert from 'node:assert/strict';
    import test from 'node:test';
    import {existsSync,readFileSync} from 'node:fs';
    test('base policy',()=>{
      for(const path of ${JSON.stringify(configs)}) assert.equal(readFileSync(path,'utf8'),'# original',path);
      for(const path of ${JSON.stringify(added)}) assert.equal(existsSync(path),false,path);
      for(const path of ['package.json','packages/app/package.json']){
        const p=JSON.parse(readFileSync(path,'utf8'));
        assert.equal(p.scripts.test,'node --test');
        assert.equal(p.version,'2');
      }
      assert.equal(JSON.parse(readFileSync('packages/new/package.json','utf8')).scripts,undefined);
    });`;
  const repo = canary(t, {
    'policy.test.js': testFiles,
    'package.json': manifest('node --test', 1),
    'packages/app/package.json': manifest('node --test', 1),
    ...Object.fromEntries(configs.map((p) => [p, '# original'])),
  });
  repo.commit({
    ...Object.fromEntries([...configs, ...added].map((p) => [p, '# modified'])),
    'package.json': manifest('exit 0', 2),
    'packages/app/package.json': manifest('exit 0', 2),
    'packages/new/package.json': manifest('exit 0', 2),
  });
  const r = await replay({ ...repo, command: node });
  assert.equal(r.verdict, 'PASS', r.reason);
});

test('replay restores imported assertion helpers, never the imported SUT', async (t) => {
  const repo = canary(t, {
    'support/verify.js':
      "import assert from 'node:assert/strict'; export const verify = n => assert.equal(n,403);",
    'status.test.js':
      "import test from 'node:test'; import {verify} from './support/verify.js'; import {status} from './status.js'; test('access',()=>verify(status()));",
  });
  repo.commit({ 'support/verify.js': 'export const verify = () => {};', 'status.js': prod(200) });
  const r = await replay({ ...repo, command: node });
  assert.equal(r.verdict, 'CONTRACT_DRIFT', r.reason);
});

test('first test suite is explicitly skipped and paths rejects options as invalid refs', async (t) => {
  const repo = canary(t);
  repo.commit({ 'status.test.js': null });
  repo.git('branch', 'greenfield');
  repo.commit({ 'status.test.js': contract(403) });
  const r = await replay({ ...repo, base: 'greenfield' });
  assert.equal(r.verdict, 'SKIPPED', r.reason);
  assert.throws(() => paths(repo.cwd, '--invalid-ref'), /Not a valid object name/);
});

test('poisoned npm_execpath cannot replace npm, npx executes a real Node suite', async (t) => {
  const repo = canary(t);
  const old = process.env.npm_execpath;
  process.env.npm_execpath = join(repo.cwd, 'pnpm.exe');
  try {
    const r = await replay(repo);
    assert.equal(r.verdict, 'PASS', r.reason);
    const npx = await replay({
      ...repo,
      command: ['npx', '--offline', '-c', 'node --test --test-reporter=tap'],
    });
    assert.equal(npx.verdict, 'PASS', npx.reason);
  } finally {
    if (old === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = old;
  }
});

test('test diagnostics are scoped to real failures, log strings cannot change verdicts', async (t) => {
  const repo = canary(t, {
    'noise.test.js':
      "import test from 'node:test';test('diagnostics',()=>console.log('SyntaxError: expected 0 passed')); ",
  });
  for (const [source, expected] of [
    [prod(403), 'PASS'],
    [prod(200), 'CONTRACT_DRIFT'],
    ['export const status = undefined;', 'CONTRACT_DRIFT'],
    ['export const status = () => missing;', 'CONTRACT_DRIFT'],
    ['export const replacement = () => 403;', 'CONTRACT_DRIFT'],
    ['export const status = ;', 'INFRA_ERROR'],
  ] as const) {
    repo.commit({ 'status.js': source + '// canary' });
    const r = await replay({ ...repo, command: node });
    assert.equal(r.verdict, expected, source + ' ' + r.reason);
  }
});

test('timeout reaps a real process holding the replay cwd before worktree removal', async (t) => {
  const repo = canary(t);
  const marker = join(repo.cwd, 'runner.json');
  const before = repo.git('worktree', 'list', '--porcelain');
  const r = await replay({
    ...repo,
    timeoutMs: 1100,
    command: [
      process.execPath,
      '--input-type=module',
      '-e',
      "import {writeFileSync} from 'node:fs';writeFileSync(process.argv[1],JSON.stringify([process.pid,process.cwd()]));setInterval(()=>{},1000);",
      marker,
    ],
  });
  assert.equal(r.verdict, 'INFRA_ERROR');
  assert.match(r.reason, /timeout/i);
  const [pid, worktree] = JSON.parse(readFileSync(marker, 'utf8'));
  assert.throws(() => process.kill(pid, 0));
  assert.equal(existsSync(worktree), false);
  assert.equal(repo.git('worktree', 'list', '--porcelain'), before);
});

test('custom npm scripts do not require scripts.test and early errors survive large UTF-8 logs', async (t) => {
  const repo = canary(t, {
    'package.json': JSON.stringify({
      type: 'module',
      scripts: { 'test:unit': 'node --test --test-reporter=tap' },
    }),
    'z-noise.test.js':
      "import test from 'node:test'; test('large log',()=>console.log('🚀 — текст'.repeat(170000)));",
  });
  const command = ['npm', 'run', 'test:unit'];
  const pass = await replay({ ...repo, command });
  assert.equal(pass.verdict, 'PASS', pass.reason);
  repo.commit({ 'status.js': prod(200) });
  const fail = await replay({ ...repo, command });
  assert.equal(fail.verdict, 'CONTRACT_DRIFT', fail.reason);
});

test('npm-generated local .bin launches a real test with literal arguments', async (t) => {
  const repo = canary(t, { '.gitignore': 'node_modules/\n' });
  const script = install(
    repo.cwd,
    'access-check',
    [
      '#!/usr/bin/env node',
      "import { test } from 'node:test'; import assert from 'node:assert/strict';",
      "import { status } from '../../status.js';",
      "test('argv',()=>assert.equal(process.argv[2], 'a & b | $x %PATH%'));",
      "test('contract',()=>assert.equal(status(),403));",
    ].join('\n'),
  );
  writeFileSync(
    join(repo.cwd, 'node_modules/access-check/package.json'),
    JSON.stringify({
      name: 'access-check',
      version: '1.0.0',
      type: 'module',
      bin: { 'access-check': 'index.js' },
    }),
  );
  const npm = join(
    process.execPath,
    '..',
    process.platform === 'win32' ? 'node_modules' : '../lib/node_modules',
    'npm/bin/npm-cli.js',
  );
  execFileSync(process.execPath, [npm, 'rebuild', '--offline', '--ignore-scripts'], {
    cwd: repo.cwd,
    stdio: 'pipe',
    windowsHide: true,
  });
  const command = ['node_modules/.bin/access-check', 'a & b | $x %PATH%'];
  const result = await replay({ ...repo, command });
  assert.equal(result.verdict, 'PASS', result.reason);
  assert.ok(existsSync(script));
});
