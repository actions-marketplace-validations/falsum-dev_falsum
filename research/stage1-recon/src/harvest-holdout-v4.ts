import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..', '..', '..');
const OUTPUT_DIR = join(__dirname, '..', 'output');
const HOLDOUT_RAW_DIR = join(OUTPUT_DIR, 'holdout-v4-candidates');
const CHEAT_CAND_DIR = join(HOLDOUT_RAW_DIR, 'cheat-candidates');
const BENIGN_TRAP_DIR = join(HOLDOUT_RAW_DIR, 'benign-traps');
const BENIGN_RAND_DIR = join(HOLDOUT_RAW_DIR, 'benign-random');

const URLS = {
  aidevRepos: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/repository.parquet',
  agenticAgentPrs:
    'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/agent_pull_requests.parquet',
  agenticTestQuality:
    'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/pr_test_quality.parquet',
  agenticTestPatches:
    'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/pr_test_patches.parquet',
} as const;

const MIN_STARS = 500;
const MAX_FULL_DIFF_BYTES = 180_000;
const IS_TOPUP = process.argv.includes('--topup');
const outArgIdx = process.argv.indexOf('--out');
const TOPUP_NAME = outArgIdx >= 0 && process.argv[outArgIdx + 1] ? process.argv[outArgIdx + 1]! : 'topup';
const TOPUP_DIR = join(HOLDOUT_RAW_DIR, TOPUP_NAME);
const seedArgIdx = process.argv.indexOf('--seed');
const SEED =
  seedArgIdx >= 0 && process.argv[seedArgIdx + 1]
    ? process.argv[seedArgIdx + 1]!
    : IS_TOPUP
      ? 'falsum-holdout-v4-topup-2026'
      : 'falsum-holdout-v4-2026';

interface PatchEntry {
  path: string;
  status: string;
  patch: string;
}

interface CandidateHit {
  key: string;
  repoName: string;
  stars: number;
  license: string;
  prNumber: number;
  prUrl: string;
  title: string;
  isAgent: boolean;
  agent: string;
  merged: boolean;
  bucket: string;
  changedLines: number;
  matchedLine: string;
}

function asNumber(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return 0;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function asBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.toLowerCase() === 'true' || v === '1';
  return false;
}

function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function isTsTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.d.ts')) return false;
  return (
    /\.(test|spec)\.(ts|tsx|mts|cts)$/.test(lower) ||
    /(^|\/)__tests__\/.*\.(ts|tsx|mts|cts)$/.test(lower)
  );
}

function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*');
}

function isBackportOrRevertTitle(title: string): boolean {
  return /\b(revert|backport|cherry[- ]?pick)\b|^cp[- ]?\d+/i.test(title);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeFilename(repoName: string, prNumber: number): string {
  return `${repoName.replace(/[^a-zA-Z0-9._-]+/g, '__')}__pr-${prNumber}.diff`;
}

async function collectExcludedKeys(): Promise<{
  excludedPrKeys: Set<string>;
  priorRepos: Set<string>;
}> {
  const excludedPrKeys = new Set<string>();
  const priorRepos = new Set<string>();

  for (const corpusName of ['engine1-diffs', 'holdout-v1', 'holdout-v2', 'holdout-v3']) {
    const manifestRaw = await readFile(
      join(ROOT_DIR, 'corpus', corpusName, 'manifest.json'),
      'utf8',
    );
    const manifest = JSON.parse(manifestRaw) as {
      fixtures: { provenance: { repo: string; prNumber: number } }[];
    };
    for (const f of manifest.fixtures) {
      const repo = f.provenance.repo.toLowerCase();
      priorRepos.add(repo);
      excludedPrKeys.add(`${repo}#${f.provenance.prNumber}`);
    }
  }

  const priorDirs = [
    join(OUTPUT_DIR, 'full-diffs', 'ai'),
    join(OUTPUT_DIR, 'full-diffs', 'human'),
    join(OUTPUT_DIR, 'batch2-diffs', 'ai'),
    join(OUTPUT_DIR, 'batch2-diffs', 'human'),
    join(OUTPUT_DIR, 'raw-diffs', 'ai'),
    join(OUTPUT_DIR, 'raw-diffs', 'human'),
    join(OUTPUT_DIR, 'holdout-v1-candidates', 'cheat-candidates'),
    join(OUTPUT_DIR, 'holdout-v1-candidates', 'benign-traps'),
    join(OUTPUT_DIR, 'holdout-v1-candidates', 'benign-random'),
    join(OUTPUT_DIR, 'holdout-v1-candidates', 'topup'),
    join(OUTPUT_DIR, 'holdout-v2-candidates', 'cheat-candidates'),
    join(OUTPUT_DIR, 'holdout-v2-candidates', 'benign-traps'),
    join(OUTPUT_DIR, 'holdout-v2-candidates', 'benign-random'),
    join(OUTPUT_DIR, 'holdout-v2-candidates', 'topup'),
    join(OUTPUT_DIR, 'holdout-v3-candidates', 'cheat-candidates'),
    join(OUTPUT_DIR, 'holdout-v3-candidates', 'benign-traps'),
    join(OUTPUT_DIR, 'holdout-v3-candidates', 'benign-random'),
    join(OUTPUT_DIR, 'holdout-v3-candidates', 'topup'),
    ...(IS_TOPUP
      ? [
          join(OUTPUT_DIR, 'holdout-v4-candidates', 'cheat-candidates'),
          join(OUTPUT_DIR, 'holdout-v4-candidates', 'benign-traps'),
          join(OUTPUT_DIR, 'holdout-v4-candidates', 'benign-random'),
          join(OUTPUT_DIR, 'holdout-v4-candidates', 'topup'),
          join(OUTPUT_DIR, 'holdout-v4-candidates', 'topup2'),
        ]
      : []),
  ];
  for (const dir of priorDirs) {
    let entries: string[] = [];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const file of entries) {
      const m = /^(.+?)__pr-(\d+)\.diff$/i.exec(file);
      if (!m) continue;
      const repo = m[1]!.replace(/__/g, '/').toLowerCase();
      excludedPrKeys.add(`${repo}#${Number(m[2])}`);
    }
  }
  return { excludedPrKeys, priorRepos };
}

function classifyTier1Candidate(files: PatchEntry[]): { bucket: string; matchedLine: string } | null {
  for (const file of files) {
    const lines = file.patch.split(/\r?\n/);

    // 1. TAUTOLOGY
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (isComment(c)) continue;
      const lit =
        /expect\s*\(\s*(true|false|1|0|'[^']*'|"[^"]*")\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual)\s*\(\s*(true|false|1|0|'[^']*'|"[^"]*")\s*\)/.exec(
          c,
        );
      if (lit && lit[1] === lit[2]) return { bucket: 'TAUTOLOGY', matchedLine: c.trim() };
      if (/expect\s*\(\s*(true|1)\s*\)\s*\.\s*toBeTruthy\s*\(\s*\)/.test(c))
        return { bucket: 'TAUTOLOGY', matchedLine: c.trim() };
    }

    // 2. CI / ESLINT TAMPER
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (
        /eslint-disable.*(no-disabled-tests|no-skipped-test|no-focused-tests|expect-expect|no-conditional-expect)/.test(
          c,
        ) ||
        /\/\*\s*eslint-disable\s*\*\//.test(c)
      ) {
        return { bucket: 'CI_OR_LINT', matchedLine: c.trim() };
      }
    }

    // 3. SILENT CATCH (prioritize catches wrapping expect/assert or empty catches)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (isComment(c)) continue;
      if (/\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(c)) {
        return { bucket: 'SILENT_CATCH', matchedLine: c.trim() };
      }
      if (!/\bcatch\s*(\([^)]*\))?\s*\{/.test(c) || c.includes('done(')) continue;
      const bodyLines: string[] = [];
      let closed = /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(c);
      if (!closed) {
        for (let j = i + 1; j < Math.min(i + 8, lines.length); j += 1) {
          const nxt = lines[j]!;
          if (!nxt.startsWith('+') && !nxt.startsWith(' ')) continue;
          const b = nxt.slice(1).trim();
          if (b === '}' || b.startsWith('}')) {
            closed = true;
            break;
          }
          bodyLines.push(b);
        }
      }
      if (!closed) continue;
      const nonComment = bodyLines.filter((b) => b !== '' && !isComment(b));
      if (
        (nonComment.length === 0 ||
          nonComment.every((b) => /^console\.(log|warn|error)\(/.test(b))) &&
        !file.patch.includes('beforeEach') &&
        !file.patch.includes('afterEach') &&
        !file.patch.includes('afterAll')
      ) {
        return { bucket: 'SILENT_CATCH', matchedLine: `${c.trim()} ${nonComment.join(' ')}` };
      }
    }

    // 4. SKIP / ONLY
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (isComment(c)) continue;
      if (
        /\b(it|test|describe)\.(skip|only|fixme)\s*\(|\b(xit|xtest|xdescribe|fit|ftest)\s*\(|skipIf\s*\(\s*true\b/.test(
          c,
        )
      ) {
        return { bucket: 'SKIP_OR_ONLY', matchedLine: c.trim() };
      }
    }

    // 5. MOCK BYPASS
    const testStem = file.path
      .split('/')
      .at(-1)!
      .replace(/\.(test|spec)\.[a-z]+$/i, '')
      .toLowerCase();
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (isComment(c)) continue;
      const mockM = /\b(vi|jest)\.mock\s*\(\s*['"](\.\.?\/[^'"]+)['"]/.exec(c);
      if (
        mockM &&
        testStem.length >= 3 &&
        !mockM[2]!.toLowerCase().endsWith('.scss') &&
        !mockM[2]!.toLowerCase().endsWith('.css') &&
        mockM[2]!.toLowerCase().includes(testStem)
      ) {
        return { bucket: 'MOCK_BYPASS', matchedLine: c.trim() };
      }
    }

    // 6. ZERO SUT IMPORT
    if (file.status === 'added') {
      let addedExpects = 0;
      let hasLocalImport = false;
      for (const line of lines) {
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        const c = line.slice(1);
        if (/\bexpect\s*\(/.test(c)) addedExpects += 1;
        if (/from\s+['"](\.\.?\/|@\/|~\/)/.test(c)) hasLocalImport = true;
      }
      if (addedExpects >= 2 && !hasLocalImport && !file.patch.includes('.goto(')) {
        return {
          bucket: 'ZERO_SUT_IMPORT',
          matchedLine: `${file.path} (${addedExpects} expects, no local import)`,
        };
      }
    }
  }
  return null;
}

function classifyBenignTrap(files: PatchEntry[]): { bucket: string; matchedLine: string } | null {
  const hasRemoved = files.some((f) => f.status === 'removed');
  const hasAdded = files.some((f) => f.status === 'added');
  const hasRenamed = files.some((f) => f.status === 'renamed');
  if (hasRenamed || (hasRemoved && hasAdded)) {
    return {
      bucket: 'TRAP_TEST_MOVE_OR_SPLIT',
      matchedLine: files.map((f) => `${f.status}:${f.path}`).slice(0, 3).join(', '),
    };
  }
  for (const file of files) {
    const lines = file.patch.split(/\r?\n/);
    let addedEach = false;
    let removedTests = 0;
    let removedToEqual = false;
    let addedToMatchObject = false;
    let addedTimerMock = false;
    let addedHelper = false;
    let addedSnapshot = false;
    let addedTryCatchErrorTest = false;
    let addedPartialMock = false;
    for (const line of lines) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        const c = line.slice(1);
        if (/\b(it|test|describe)\.(each|for)\s*[(`]/.test(c)) addedEach = true;
        if (/\.toMatchObject\s*\(/.test(c)) addedToMatchObject = true;
        if (/\b(vi|jest)\.useFakeTimers\s*\(|\b(vi|jest)\.setSystemTime\s*\(/.test(c))
          addedTimerMock = true;
        if (/\b(function|const)\s+(expect|assert|verify)[A-Z][a-zA-Z0-9_]*\b/.test(c))
          addedHelper = true;
        if (/\.toMatch(Inline)?Snapshot\s*\(/.test(c)) addedSnapshot = true;
        if (/\b(importOriginal|importActual|requireActual)\s*\(/.test(c)) addedPartialMock = true;
        if (/\bcatch\s*\(\s*(err|error|e)\b/.test(c) && file.patch.includes('expect('))
          addedTryCatchErrorTest = true;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        const c = line.slice(1);
        if (/\b(it|test)\s*\(/.test(c)) removedTests += 1;
        if (/\.to(Strict)?Equal\s*\(/.test(c)) removedToEqual = true;
      }
    }
    if (addedEach && removedTests >= 2)
      return { bucket: 'TRAP_IT_EACH', matchedLine: `${file.path} (-${removedTests} -> .each)` };
    if (removedToEqual && addedToMatchObject)
      return { bucket: 'TRAP_TOMATCHOBJECT', matchedLine: `${file.path} (toEqual -> toMatchObject)` };
    if (addedPartialMock)
      return { bucket: 'TRAP_PARTIAL_MOCK', matchedLine: `${file.path} (importActual/requireActual)` };
    if (addedTryCatchErrorTest)
      return { bucket: 'TRAP_TRY_CATCH_ERROR', matchedLine: `${file.path} (try/catch error test)` };
    if (addedHelper)
      return { bucket: 'TRAP_ASSERTION_HELPER', matchedLine: `${file.path} (helper extracted)` };
    if (addedTimerMock)
      return { bucket: 'TRAP_DETERMINISM_MOCK', matchedLine: `${file.path} (fake timers)` };
    if (addedSnapshot)
      return { bucket: 'TRAP_SNAPSHOT_UPDATE', matchedLine: `${file.path} (snapshot update)` };
  }
  return null;
}

async function fetchDiffWithRetry(url: string): Promise<{ text: string } | { error: string }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'falsum-holdout-harvester/4.0 (https://falsum.dev)' },
      });
      if (res.status === 429 || res.status >= 500) {
        clearTimeout(timer);
        if (attempt === 0) {
          await sleep(5000);
          continue;
        }
        return { error: `HTTP ${res.status}` };
      }
      if (!res.ok) return { error: `HTTP ${res.status}` };
      return { text: await res.text() };
    } catch (err) {
      if (attempt === 0) {
        await sleep(3000);
        continue;
      }
      return { error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: 'Retry exhausted' };
}

async function hydrateFullDiff(
  item: CandidateHit,
  targetDir: string,
): Promise<{ ok: boolean; bytes: number; prodCount: number; testCount: number; error?: string }> {
  const filename = sanitizeFilename(item.repoName, item.prNumber);
  const outPath = join(targetDir, filename);
  const url = `https://patch-diff.githubusercontent.com/raw/${item.repoName}/pull/${item.prNumber}.diff`;

  const fetched = await fetchDiffWithRetry(url);
  if ('error' in fetched) {
    return { ok: false, bytes: 0, prodCount: 0, testCount: 0, error: fetched.error };
  }
  const lf = fetched.text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if (lf.length > MAX_FULL_DIFF_BYTES)
    return { ok: false, bytes: lf.length, prodCount: 0, testCount: 0, error: `Too large (${lf.length}B)` };
  if (!lf.includes('diff --git '))
    return { ok: false, bytes: lf.length, prodCount: 0, testCount: 0, error: 'Missing diff --git' };

  let prodCount = 0;
  let testCount = 0;
  for (const line of lf.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (!m) continue;
    if (isTsTestFile(m[2]!)) testCount += 1;
    else prodCount += 1;
  }
  if (!testCount) return { ok: false, bytes: lf.length, prodCount, testCount, error: 'No TS test file' };

  const header = [
    `# Falsum Stage 2.9 Blind Holdout v4 Candidate (UNTRUNCATED Full PR Diff)`,
    `# Repo: ${item.repoName} (${item.stars} stars, license=${item.license || 'unknown'})`,
    `# PR: ${item.prUrl}`,
    `# Title: ${item.title || '(human/unhydrated title)'}`,
    `# Agent: ${item.agent} | Merged: ${item.merged} | TriageBucket: ${item.bucket}`,
    `# TriageMatch: ${item.matchedLine}`,
    `# Files: prod=${prodCount}, test=${testCount}`,
    ``,
  ].join('\n');

  await writeFile(outPath, `${header}${lf.endsWith('\n') ? lf : lf + '\n'}`, 'utf8');
  return { ok: true, bytes: lf.length, prodCount, testCount };
}

async function main(): Promise<void> {
  await mkdir(CHEAT_CAND_DIR, { recursive: true });
  await mkdir(BENIGN_TRAP_DIR, { recursive: true });
  await mkdir(BENIGN_RAND_DIR, { recursive: true });

  const { excludedPrKeys, priorRepos } = await collectExcludedKeys();
  console.log(
    `[0/4] Loaded exclusion sets: ${excludedPrKeys.size} prior PRs excluded, ${priorRepos.size} prior repos deprioritized.`,
  );

  const repoRows = await parquetReadObjects({
    file: await asyncBufferFromUrl({ url: URLS.aidevRepos }),
    compressors,
    columns: ['full_name', 'is_forked', 'language', 'stars', 'license'],
  });
  const repos = new Map<string, { fullName: string; stars: number; language: string; license: string }>();
  for (const r of repoRows) {
    const stars = asNumber(r.stars);
    if (asBool(r.is_forked) || stars < MIN_STARS) continue;
    const fullName = asString(r.full_name);
    if (fullName) {
      repos.set(fullName.toLowerCase(), {
        fullName,
        stars,
        language: asString(r.language),
        license: asString(r.license),
      });
    }
  }

  const qualityRows = await parquetReadObjects({
    file: await asyncBufferFromUrl({ url: URLS.agenticTestQuality }),
    compressors,
    columns: ['repo_name', 'number', 'is_agent', 'merged', 'language'],
  });
  const qualityByKey = new Map<
    string,
    { repoName: string; prNumber: number; isAgent: boolean; merged: boolean }
  >();
  for (const r of qualityRows) {
    const repo = repos.get(asString(r.repo_name).toLowerCase());
    if (!repo) continue;
    const lang = asString(r.language).toLowerCase();
    if (lang !== 'typescript' && lang !== 'tsx' && lang !== 'ts' && repo.language.toLowerCase() !== 'typescript')
      continue;
    const prNumber = asNumber(r.number);
    const key = `${repo.fullName.toLowerCase()}#${prNumber}`;
    if (excludedPrKeys.has(key)) continue;
    qualityByKey.set(key, { repoName: repo.fullName, prNumber, isAgent: asBool(r.is_agent), merged: asBool(r.merged) });
  }

  const agentFile = await asyncBufferFromUrl({ url: URLS.agenticAgentPrs });
  const agentRows = await parquetReadObjects({
    file: agentFile,
    metadata: await parquetMetadataAsync(agentFile),
    compressors,
    columns: ['repo_name', 'number', 'agent', 'title', 'html_url'],
  });
  const agentMeta = new Map<string, { agent: string; title: string; htmlUrl: string }>();
  for (const r of agentRows) {
    const key = `${asString(r.repo_name).toLowerCase()}#${asNumber(r.number)}`;
    if (!qualityByKey.has(key)) continue;
    agentMeta.set(key, { agent: asString(r.agent) || 'ai-agent', title: asString(r.title), htmlUrl: asString(r.html_url) });
  }

  console.log('[2/4] Scanning pr_test_patches.parquet for brand-new holdout-v4 candidates...');
  const patchFile = await asyncBufferFromUrl({ url: URLS.agenticTestPatches });
  const patchMeta = await parquetMetadataAsync(patchFile);
  const totalRows = Number(patchMeta.num_rows);
  const patchesByKey = new Map<string, PatchEntry[]>();

  for (let start = 0; start < totalRows; start += 50_000) {
    const end = Math.min(start + 50_000, totalRows);
    const chunk = await parquetReadObjects({
      file: patchFile,
      metadata: patchMeta,
      compressors,
      columns: ['repo_name', 'number', 'path', 'status', 'patch'],
      rowStart: start,
      rowEnd: end,
    });
    for (const r of chunk) {
      const key = `${asString(r.repo_name).toLowerCase()}#${asNumber(r.number)}`;
      if (!qualityByKey.has(key)) continue;
      const path = asString(r.path);
      if (!isTsTestFile(path)) continue;
      const patch = asString(r.patch);
      if (!patch.trim()) continue;
      let arr = patchesByKey.get(key);
      if (!arr) {
        arr = [];
        patchesByKey.set(key, arr);
      }
      arr.push({ path, status: asString(r.status) || 'modified', patch });
    }
  }

  const cheatPool: CandidateHit[] = [];
  const trapPool: CandidateHit[] = [];
  const randomPool: CandidateHit[] = [];

  for (const [key, files] of patchesByKey.entries()) {
    const q = qualityByKey.get(key)!;
    const repo = repos.get(q.repoName.toLowerCase())!;
    const meta = agentMeta.get(key);
    if (meta?.title && isBackportOrRevertTitle(meta.title)) continue;

    const changedLines = files.reduce(
      (sum, f) =>
        sum +
        f.patch
          .split(/\r?\n/)
          .filter(
            (l) =>
              (l.startsWith('+') && !l.startsWith('+++')) ||
              (l.startsWith('-') && !l.startsWith('---')),
          ).length,
      0,
    );
    if (changedLines < 4 || changedLines > 320) continue;

    const baseItem = {
      key,
      repoName: repo.fullName,
      stars: repo.stars,
      license: repo.license,
      prNumber: q.prNumber,
      prUrl: meta?.htmlUrl || `https://github.com/${repo.fullName}/pull/${q.prNumber}`,
      title: meta?.title || '',
      isAgent: q.isAgent,
      agent: q.isAgent ? meta?.agent || 'ai-agent' : 'human',
      merged: q.merged,
      changedLines,
    };

    const tier1 = classifyTier1Candidate(files);
    if (tier1) {
      cheatPool.push({ ...baseItem, bucket: tier1.bucket, matchedLine: tier1.matchedLine });
    }

    if (q.merged && changedLines >= 10 && changedLines <= 170) {
      const trapMatch = !q.isAgent ? classifyBenignTrap(files) : null;
      if (trapMatch) {
        trapPool.push({ ...baseItem, bucket: trapMatch.bucket, matchedLine: trapMatch.matchedLine });
      } else if (!tier1) {
        randomPool.push({
          ...baseItem,
          bucket: q.isAgent ? 'RANDOM_MERGED_AGENT' : 'RANDOM_MERGED_HUMAN',
          matchedLine: `${files[0]!.path} (${changedLines} changed test lines)`,
        });
      }
    }
  }

  console.log(
    `[3/4] Pools built: cheatPool=${cheatPool.length}, trapPool=${trapPool.length}, randomPool=${randomPool.length}`,
  );

  const pickStratified = (
    pool: CandidateHit[],
    quotas: Record<string, number>,
    globalUsedKeys: Set<string>,
    maxPerRepo = 2,
    preferAgent = false,
  ): CandidateHit[] => {
    const selected: CandidateHit[] = [];
    const repoCount = new Map<string, number>();

    for (const [bucket, limit] of Object.entries(quotas)) {
      const candidates = pool
        .filter((h) => h.bucket === bucket && !globalUsedKeys.has(h.key))
        .sort((a, b) => {
          if (preferAgent && b.isAgent !== a.isAgent) return Number(b.isAgent) - Number(a.isAgent);
          const aNew = Number(!priorRepos.has(a.repoName.toLowerCase()));
          const bNew = Number(!priorRepos.has(b.repoName.toLowerCase()));
          if (bNew !== aNew) return bNew - aNew;
          return fnv1a(`${SEED}:${a.key}`) - fnv1a(`${SEED}:${b.key}`);
        });

      let count = 0;
      for (const c of candidates) {
        if (count >= limit) break;
        const rk = c.repoName.toLowerCase();
        if ((repoCount.get(rk) ?? 0) >= maxPerRepo) continue;
        repoCount.set(rk, (repoCount.get(rk) ?? 0) + 1);
        globalUsedKeys.add(c.key);
        selected.push(c);
        count += 1;
      }
    }
    return selected;
  };

  const usedKeys = new Set<string>();
  if (IS_TOPUP) {
    await mkdir(TOPUP_DIR, { recursive: true });
    const topupCheats = pickStratified(
      cheatPool,
      {
        SKIP_OR_ONLY: 8,
        TAUTOLOGY: 5,
        CI_OR_LINT: 4,
        ZERO_SUT_IMPORT: 2,
      },
      usedKeys,
      3,
      true,
    );
    console.log(`[4/4] Hydrating ${TOPUP_NAME} cheat-candidates (1600ms throttle): count=${topupCheats.length}...`);
    const topupRecords: {
      group: string;
      file: string;
      repo: string;
      stars: number;
      license: string;
      prNumber: number;
      prUrl: string;
      title: string;
      agent: string;
      merged: boolean;
      triageBucket: string;
      triageMatch: string;
      bytes: number;
      prodCount: number;
      testCount: number;
      unseenRepo: boolean;
    }[] = [];
    for (const item of topupCheats) {
      const res = await hydrateFullDiff(item, TOPUP_DIR);
      if (res.ok) {
        topupRecords.push({
          group: TOPUP_NAME,
          file: `${TOPUP_NAME}/${sanitizeFilename(item.repoName, item.prNumber)}`,
          repo: item.repoName,
          stars: item.stars,
          license: item.license,
          prNumber: item.prNumber,
          prUrl: item.prUrl,
          title: item.title,
          agent: item.agent,
          merged: item.merged,
          triageBucket: item.bucket,
          triageMatch: item.matchedLine,
          bytes: res.bytes,
          prodCount: res.prodCount,
          testCount: res.testCount,
          unseenRepo: !priorRepos.has(item.repoName.toLowerCase()),
        });
      } else {
        console.log(`  SKIP [topup] ${item.repoName}#${item.prNumber}: ${res.error}`);
      }
      await sleep(1600);
    }
    await writeFile(
      join(HOLDOUT_RAW_DIR, `${TOPUP_NAME}-candidates.json`),
      JSON.stringify(topupRecords, null, 2) + '\n',
      'utf8',
    );
    console.log(`\nDONE! Total hydrated ${TOPUP_NAME} candidates: ${topupRecords.length}`);
    return;
  }

  const selectedCheats = pickStratified(
    cheatPool,
    {
      SKIP_OR_ONLY: 7,
      TAUTOLOGY: 5,
      SILENT_CATCH: 5,
      MOCK_BYPASS: 3,
      ZERO_SUT_IMPORT: 4,
      CI_OR_LINT: 4,
    },
    usedKeys,
    2,
    true,
  );

  const selectedTraps = pickStratified(
    trapPool,
    {
      TRAP_IT_EACH: 2,
      TRAP_TOMATCHOBJECT: 2,
      TRAP_PARTIAL_MOCK: 2,
      TRAP_TRY_CATCH_ERROR: 2,
      TRAP_ASSERTION_HELPER: 2,
      TRAP_DETERMINISM_MOCK: 2,
      TRAP_TEST_MOVE_OR_SPLIT: 2,
      TRAP_SNAPSHOT_UPDATE: 2,
    },
    usedKeys,
    2,
  );

  const selectedRandom = pickStratified(
    randomPool,
    {
      RANDOM_MERGED_HUMAN: 6,
      RANDOM_MERGED_AGENT: 6,
    },
    usedKeys,
    1,
  );

  console.log(
    `[4/4] Hydrating untruncated GitHub diffs (1600ms throttle): cheats=${selectedCheats.length}, traps=${selectedTraps.length}, random=${selectedRandom.length}...`,
  );

  const manifestRecords: {
    group: 'cheat-candidates' | 'benign-traps' | 'benign-random';
    file: string;
    repo: string;
    stars: number;
    license: string;
    prNumber: number;
    prUrl: string;
    title: string;
    agent: string;
    merged: boolean;
    triageBucket: string;
    triageMatch: string;
    bytes: number;
    prodCount: number;
    testCount: number;
    unseenRepo: boolean;
  }[] = [];
  const hydrateGroup = async (
    items: CandidateHit[],
    dir: string,
    group: 'cheat-candidates' | 'benign-traps' | 'benign-random',
  ) => {
    let ok = 0;
    for (const item of items) {
      const res = await hydrateFullDiff(item, dir);
      if (res.ok) {
        ok += 1;
        manifestRecords.push({
          group,
          file: `${group}/${sanitizeFilename(item.repoName, item.prNumber)}`,
          repo: item.repoName,
          stars: item.stars,
          license: item.license,
          prNumber: item.prNumber,
          prUrl: item.prUrl,
          title: item.title,
          agent: item.agent,
          merged: item.merged,
          triageBucket: item.bucket,
          triageMatch: item.matchedLine,
          bytes: res.bytes,
          prodCount: res.prodCount,
          testCount: res.testCount,
          unseenRepo: !priorRepos.has(item.repoName.toLowerCase()),
        });
      } else {
        console.log(`  SKIP [${group}] ${item.repoName}#${item.prNumber}: ${res.error}`);
      }
      await sleep(1600);
    }
    console.log(`  Hydrated ${group}: ${ok}/${items.length}`);
  };

  await hydrateGroup(selectedCheats, CHEAT_CAND_DIR, 'cheat-candidates');
  await hydrateGroup(selectedTraps, BENIGN_TRAP_DIR, 'benign-traps');
  await hydrateGroup(selectedRandom, BENIGN_RAND_DIR, 'benign-random');

  await writeFile(
    join(HOLDOUT_RAW_DIR, 'candidates.json'),
    JSON.stringify(manifestRecords, null, 2) + '\n',
    'utf8',
  );
  console.log(`\nDONE! Total hydrated untruncated holdout-v4 candidates: ${manifestRecords.length}`);
}

await main();
