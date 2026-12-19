#!/usr/bin/env node
import { failure, type Receipt } from '@falsum/core';
import { check } from './check.ts';
import { withRevision } from './repository.ts';

const args = process.argv.slice(2);
const hook = args[0] === 'hook';
const cursor = hook && args[1] === 'cursor';
const json = !hook && args.includes('--json');

async function execute(): Promise<Receipt> {
  const [command, ...options] = args;
  if (hook) {
    const target = options.shift();
    if (!cursor && target !== 'claude-code')
      throw new Error('Expected hook claude-code or hook cursor');
  } else if (command !== 'check')
    throw new Error('Usage: falsum check [--base <ref>] [--json] [--no-replay]');
  let base = 'main',
    noReplay = false;
  while (options.length) {
    const option = options.shift();
    if (option === '--base') {
      const value = options.shift();
      if (!value || value.startsWith('-')) throw new Error('Expected a Git ref after --base');
      base = value;
    } else if (!hook && option === '--no-replay') noReplay = true;
    else if (hook || option !== '--json') throw new Error('Unknown option: ' + option);
  }
  return withRevision(base, hook, (revision) => check(revision, noReplay));
}

function describe(result: Receipt) {
  const lines = result.findings.map(
    (f) =>
      f.file + ':' + f.line + ' ' + f.ruleId + ' ' + f.reason + (f.side === 'old' ? ' [base]' : ''),
  );
  if (result.replay?.verdict === 'CONTRACT_DRIFT')
    lines.push('CONTRACT_DRIFT ' + result.replay.reason);
  for (const error of result.errors) lines.push('INFRA_ERROR ' + error.split('\n')[0]);
  return lines.join('\n');
}

const result = await execute().catch(failure);
const status = result.verdict === 'PASS' ? 0 : result.verdict === 'BLOCK' ? 1 : 2;
if (cursor) {
  console.log(JSON.stringify(status ? { followup_message: describe(result) } : {}));
} else {
  if (json) console.log(JSON.stringify(result));
  else if (status) console.error(describe(result));
  process.exitCode = hook && status ? 2 : status;
}
