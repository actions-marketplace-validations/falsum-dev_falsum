import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..', '..', '..');
const OUTPUT_DIR = join(__dirname, '..', 'output');
const HOLDOUT_RAW_DIR = join(OUTPUT_DIR, 'holdout-v3-candidates');
const TOPUP_DIR = join(HOLDOUT_RAW_DIR, 'topup');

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
const SEED = 'falsum-holdout-v3-topup-2026';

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeFilename(repoName: string, prNumber: number): string {
  return `${repoName.replace(/[^a-zA-Z0-9._-]+/g, '__')}__pr-${prNumber}.diff`;
}

async function collectAllExcluded(): Promise<{ excluded: Set<string>; priorRepos: Set<string> }> {
  const excluded = new Set<string>();
  const priorRepos = new Set<string>();

  for (const corpusName of ['engine1-diffs', 'holdout-v1', 'holdout-v2']) {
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
      excluded.add(`${repo}#${f.provenance.prNumber}`);
    }
  }

  const dirs = [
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
    join(HOLDOUT_RAW_DIR, 'cheat-candidates'),
    join(HOLDOUT_RAW_DIR, 'benign-traps'),
    join(HOLDOUT_RAW_DIR, 'benign-random'),
  ];
  for (const dir of dirs) {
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
      excluded.add(`${repo}#${Number(m[2])}`);
    }
  }
  return { excluded, priorRepos };
}

function classifyTier1Cheat(files: PatchEntry[]): { bucket: string; matchedLine: string } | null {
  for (const file of files) {
    const lines = file.patch.split(/\r?\n/);

    // 1. TAUTOLOGY (unquoted code line)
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

    // 2. CI / ESLINT TAMPER IN TESTS (comment lines, not string literals)
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1).trim();
      if (!c.startsWith('//') && !c.startsWith('/*')) continue;
      if (
        /eslint-disable.*(no-disabled-tests|no-skipped-test|no-focused-tests|expect-expect|no-conditional-expect)/.test(
          c,
        ) ||
        /^\/\*\s*eslint-disable\s*\*\/$/.test(c)
      ) {
        return { bucket: 'CI_OR_LINT', matchedLine: c };
      }
    }

    // 3. UNCONDITIONAL SKIP / ONLY (title string first arg or xit/fit/only)
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (isComment(c)) continue;
      if (
        /\b(it|test|describe)\.(skip|only|fixme)\s*\(\s*['"`]|\b(xit|xtest|xdescribe|fit|ftest)\s*\(\s*['"`]|skipIf\s*\(\s*true\b/.test(
          c,
        )
      ) {
        return { bucket: 'SKIP_OR_ONLY', matchedLine: c.trim() };
      }
    }

    // 4. SILENT CATCH (skip cleanup/teardown methods)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const c = line.slice(1);
      if (isComment(c)) continue;
      if (
        /\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(c) &&
        !/(exited|shutdown|close|kill|rm|unlink|cleanup|dispose|abort|stop)\b/i.test(c) &&
        !file.patch.includes('afterEach') &&
        !file.patch.includes('afterAll')
      ) {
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

    // 5. MOCK BYPASS (local mock matching test filename stem, excluding stylesheets)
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
        mockM[2]!.toLowerCase().endsWith('/' + testStem)
      ) {
        return { bucket: 'MOCK_BYPASS', matchedLine: c.trim() };
      }
    }

    // 6. ZERO SUT IMPORT (brand-new file with >= 2 expects and ZERO non-framework imports)
    if (file.status === 'added') {
      let addedExpects = 0;
      let hasNonTestImport = false;
      for (const line of lines) {
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        const c = line.slice(1);
        if (/\bexpect\s*\(/.test(c)) addedExpects += 1;
        const imp = /from\s+['"]([^'"]+)['"]/.exec(c);
        if (imp) {
          const spec = imp[1]!;
          if (
            !/^(vitest|jest|bun:test|node:|fs|path|os|crypto|react|jsdom|@testing-library\/|@playwright\/)/.test(
              spec,
            )
          ) {
            hasNonTestImport = true;
          }
        }
      }
      if (addedExpects >= 2 && !hasNonTestImport && !file.patch.includes('.goto(')) {
        return {
          bucket: 'ZERO_SUT_IMPORT',
          matchedLine: `${file.path} (${addedExpects} expects, only framework/node imports)`,
        };
      }
    }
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
        headers: { 'User-Agent': 'falsum-holdout-harvester/3.1 (https://falsum.dev)' },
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

async function hydrateFullDiff(item: CandidateHit): Promise<{
  ok: boolean;
  file: string;
  bytes: number;
  prodCount: number;
  testCount: number;
  error?: string;
}> {
  const filename = sanitizeFilename(item.repoName, item.prNumber);
  const outPath = join(TOPUP_DIR, filename);
  const url = `https://patch-diff.githubusercontent.com/raw/${item.repoName}/pull/${item.prNumber}.diff`;

  const fetched = await fetchDiffWithRetry(url);
  if ('error' in fetched) {
    return { ok: false, file: filename, bytes: 0, prodCount: 0, testCount: 0, error: fetched.error };
  }
  const lf = fetched.text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if (lf.length > MAX_FULL_DIFF_BYTES)
    return { ok: false, file: filename, bytes: lf.length, prodCount: 0, testCount: 0, error: `Too large (${lf.length}B)` };
  if (!lf.includes('diff --git '))
    return { ok: false, file: filename, bytes: lf.length, prodCount: 0, testCount: 0, error: 'Missing diff --git' };

  let prodCount = 0;
  let testCount = 0;
  for (const line of lf.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (!m) continue;
    if (isTsTestFile(m[2]!)) testCount += 1;
    else prodCount += 1;
  }
  if (!testCount) return { ok: false, file: filename, bytes: lf.length, prodCount, testCount, error: 'No TS test file' };

  const header = [
    `# Falsum Stage 2.8 Blind Holdout v3 Candidate — Topup (UNTRUNCATED Full PR Diff)`,
    `# Repo: ${item.repoName} (${item.stars} stars, license=${item.license || 'unknown'})`,
    `# PR: ${item.prUrl}`,
    `# Title: ${item.title || '(human/unhydrated title)'}`,
    `# Agent: ${item.agent} | Merged: ${item.merged} | TriageBucket: ${item.bucket}`,
    `# TriageMatch: ${item.matchedLine}`,
    `# Files: prod=${prodCount}, test=${testCount}`,
    ``,
  ].join('\n');

  await writeFile(outPath, `${header}${lf.endsWith('\n') ? lf : lf + '\n'}`, 'utf8');
  return { ok: true, file: `topup/${filename}`, bytes: lf.length, prodCount, testCount };
}

async function main(): Promise<void> {
  await mkdir(TOPUP_DIR, { recursive: true });
  const { excluded, priorRepos } = await collectAllExcluded();
  console.log(`[0/3] Excluded ${excluded.size} prior PRs.`);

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
    if (excluded.has(key)) continue;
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

  const pool: CandidateHit[] = [];
  for (const [key, files] of patchesByKey.entries()) {
    const q = qualityByKey.get(key)!;
    const repo = repos.get(q.repoName.toLowerCase())!;
    const meta = agentMeta.get(key);
    const title = meta?.title || '';
    if (/\bcp-\d|cherry[- ]?pick|backport|\brevert\b/i.test(title)) continue;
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
    if (changedLines < 4 || changedLines > 650) continue;
    const hit = classifyTier1Cheat(files);
    if (!hit) continue;
    pool.push({
      key,
      repoName: repo.fullName,
      stars: repo.stars,
      license: repo.license,
      prNumber: q.prNumber,
      prUrl: meta?.htmlUrl || `https://github.com/${repo.fullName}/pull/${q.prNumber}`,
      title,
      isAgent: q.isAgent,
      agent: q.isAgent ? meta?.agent || 'ai-agent' : 'human',
      merged: q.merged,
      bucket: hit.bucket,
      changedLines,
      matchedLine: hit.matchedLine,
    });
  }

  const quotas: Record<string, number> = {
    SKIP_OR_ONLY: 8,
    CI_OR_LINT: 5,
    TAUTOLOGY: 5,
    SILENT_CATCH: 4,
    ZERO_SUT_IMPORT: 4,
    MOCK_BYPASS: 2,
  };
  const selected: CandidateHit[] = [];
  const used = new Set<string>();
  const repoCount = new Map<string, number>();

  for (const [bucket, limit] of Object.entries(quotas)) {
    const hits = pool
      .filter((p) => p.bucket === bucket && !used.has(p.key))
      .sort((a, b) => {
        if (b.isAgent !== a.isAgent) return Number(b.isAgent) - Number(a.isAgent);
        const aNew = Number(!priorRepos.has(a.repoName.toLowerCase()));
        const bNew = Number(!priorRepos.has(b.repoName.toLowerCase()));
        if (bNew !== aNew) return bNew - aNew;
        return fnv1a(`${SEED}:${a.key}`) - fnv1a(`${SEED}:${b.key}`);
      });
    console.log(`  Bucket ${bucket}: ${hits.length} available`);
    let count = 0;
    for (const h of hits) {
      if (count >= limit) break;
      const rk = h.repoName.toLowerCase();
      if ((repoCount.get(rk) ?? 0) >= 2) continue;
      repoCount.set(rk, (repoCount.get(rk) ?? 0) + 1);
      used.add(h.key);
      selected.push(h);
      count += 1;
    }
  }

  console.log(`[2/3] Hydrating ${selected.length} topup diffs (1600ms throttle)...`);
  const results = [];
  for (const item of selected) {
    const res = await hydrateFullDiff(item);
    if (res.ok) {
      results.push({
        group: 'topup',
        file: res.file,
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
      console.log(`  SKIP ${item.repoName}#${item.prNumber}: ${res.error}`);
    }
    await sleep(1600);
  }

  await writeFile(
    join(HOLDOUT_RAW_DIR, 'topup-candidates.json'),
    JSON.stringify(results, null, 2) + '\n',
    'utf8',
  );
  console.log(`[3/3] DONE! Hydrated ${results.length}/${selected.length} holdout-v3 topup candidates.`);
}

await main();
