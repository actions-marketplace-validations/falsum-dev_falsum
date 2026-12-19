import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

export const prod = (status: number) => 'export const status = () => ' + status + ';\n';
export const contract = (status: number) =>
  [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { status } from './status.js';",
    "test('доступ — 🚀', () => assert.equal(status(), " + status + '));',
    '',
  ].join('\n');

export function canary(t: TestContext, extras: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'falsum-canary-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Falsum Canary');
  git('config', 'user.email', 'canary@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'commit.gpgsign', 'false');
  const commit = (files: Record<string, string | null>) => {
    for (const [path, content] of Object.entries(files)) {
      const file = join(cwd, path);
      if (content === null) unlinkSync(file);
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
    }
    git('add', '-A');
    git('commit', '--quiet', '-m', 'canary');
  };
  commit({
    'package.json': JSON.stringify({
      type: 'module',
      scripts: { test: 'node --test --test-reporter=tap' },
    }),
    'status.js': prod(403),
    'status.test.js': contract(403),
    ...extras,
  });
  git('switch', '-qc', 'pr');
  return { cwd, git, commit, base: 'main' };
}
