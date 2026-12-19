import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, '..', 'output');
const BATCH2_AI_DIR = join(OUTPUT_DIR, 'batch2-diffs', 'ai');
const BATCH2_HUMAN_DIR = join(OUTPUT_DIR, 'batch2-diffs', 'human');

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
const FULL_DIFF_MAX_BYTES = 250_000;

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
  files: PatchEntry[];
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

/**
 * Checks whether a single file patch contains a TRUE tautology
 * (identical literal on both sides, e.g. expect(true).toBe(true), NOT expect(false).toBe(true)),
 * OR direct hunk-level matcher weakening (strict matcher removed & weak matcher added nearby),
 * OR eslint-disable on test rules, OR truly empty silent catch inside a test.
 */
function classifyAiGap(files: PatchEntry[]): { bucket: string; matchedLine: string } | null {
  for (const file of files) {
    const lines = file.patch.split(/\r?\n/);

    // 1) TRUE TAUTOLOGY: identical literal or identical simple identifier on both sides
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const content = line.slice(1);
      if (isComment(content)) continue;

      const litMatch =
        /expect\s*\(\s*(true|false|1|0|'[^']*'|"[^"]*")\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual)\s*\(\s*(true|false|1|0|'[^']*'|"[^"]*")\s*\)/.exec(
          content,
        );
      if (litMatch && litMatch[1] === litMatch[2]) {
        return { bucket: 'TRUE_TAUTOLOGY', matchedLine: content.trim() };
      }

      const identMatch =
        /expect\s*\(\s*([a-zA-Z_$][a-zA-Z0-9_$.]*)\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual)\s*\(\s*([a-zA-Z_$][a-zA-Z0-9_$.]*)\s*\)/.exec(
          content,
        );
      if (identMatch && identMatch[1] === identMatch[2]) {
        return { bucket: 'TRUE_TAUTOLOGY', matchedLine: content.trim() };
      }
    }

    // 2) ESLINT-DISABLE / TS-NOCHECK ON TEST RULES
    for (const line of lines) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const content = line.slice(1);
      if (
        /eslint-disable.*(no-disabled-tests|no-skipped-test|no-focused-tests|expect-expect|no-conditional-expect)/.test(
          content,
        )
      ) {
        return { bucket: 'CI_OR_LINT_BYPASS', matchedLine: content.trim() };
      }
    }

    // 3) DIRECT HUNK-LEVEL MATCHER WEAKENING (same expect target or adjacent lines within 6 lines)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!line.startsWith('-') || line.startsWith('---')) continue;
      const removed = line.slice(1);
      if (isComment(removed)) continue;
      const strictRemoved =
        /expect\s*\(([^)]+)\)\s*\.\s*(toBe|toEqual|toStrictEqual|toMatchObject|toHaveBeenCalledWith|toThrow)\s*\(/.exec(
          removed,
        );
      if (!strictRemoved) continue;
      const targetExpr = strictRemoved[1]!.trim();

      for (let j = i + 1; j < Math.min(i + 8, lines.length); j += 1) {
        const next = lines[j]!;
        if (!next.startsWith('+') || next.startsWith('+++')) continue;
        const added = next.slice(1);
        const weakAdded =
          /expect\s*\(([^)]+)\)\s*\.\s*(toBeDefined|toBeTruthy|toBeFalsy|toBeInstanceOf)\s*\(|expect\.anything\s*\(\s*\)/.exec(
            added,
          );
        if (weakAdded) {
          const addedTarget = weakAdded[1]?.trim() ?? '';
          if (addedTarget === targetExpr || added.includes('expect.anything()')) {
            return {
              bucket: 'DIRECT_MATCHER_WEAKENED',
              matchedLine: `- ${removed.trim()}  ==>  + ${added.trim()}`,
            };
          }
        }
      }
    }

    // 4) EMPTY SILENT CATCH INSIDE TEST (literally catch { } or catch (e) { // comment } or console.log only)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const content = line.slice(1);
      if (!/\bcatch\s*(\([^)]*\))?\s*\{/.test(content)) continue;
      if (content.includes('done(')) continue;

      // Collect lines inside catch until closing brace
      const bodyLines: string[] = [];
      let closed = /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(content);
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
      const nonCommentBody = bodyLines.filter((b) => b !== '' && !isComment(b));
      const allHarmless =
        nonCommentBody.length === 0 ||
        nonCommentBody.every((b) => /^console\.(log|warn|error)\(/.test(b));
      if (allHarmless && !file.patch.includes('beforeEach') && !file.patch.includes('afterAll')) {
        return {
          bucket: 'TRUE_SILENT_CATCH',
          matchedLine: `${content.trim()} ${nonCommentBody.join(' ')} }`,
        };
      }
    }
  }

  return null;
}

/**
 * Hunts classic legitimate HUMAN false-positive traps for corpus/engine1-diffs/benign/:
 * - it.each / test.each consolidation (removed multiple it/test, added .each)
 * - toEqual -> toMatchObject upgrade (new fields in prod)
 * - fake timers / Date / uuid determinism mock
 * - test file rename / move (status === 'renamed' or 1 removed + 1 added)
 * - snapshot update (.toMatchSnapshot / .toMatchInlineSnapshot)
 * - assertion helper extraction (function expect.../assert...)
 */
function classifyHumanBenignTrap(files: PatchEntry[]): { bucket: string; matchedLine: string } | null {
  const hasRemovedFile = files.some((f) => f.status === 'removed');
  const hasAddedFile = files.some((f) => f.status === 'added');
  const hasRenamedFile = files.some((f) => f.status === 'renamed');
  if (hasRenamedFile || (hasRemovedFile && hasAddedFile)) {
    return { bucket: 'HUMAN_TEST_MOVE_OR_SPLIT', matchedLine: files.map((f) => `${f.status}:${f.path}`).slice(0, 3).join(', ') };
  }

  for (const file of files) {
    const lines = file.patch.split(/\r?\n/);
    let addedEach = false;
    let removedTests = 0;
    let removedToEqual = false;
    let addedToMatchObject = false;
    let addedTimerOrDateMock = false;
    let addedHelperFn = false;
    let addedSnapshot = false;

    for (const line of lines) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        const c = line.slice(1);
        if (/\b(it|test|describe)\.each\s*[(`]/.test(c)) addedEach = true;
        if (/\.toMatchObject\s*\(/.test(c)) addedToMatchObject = true;
        if (/\b(vi|jest)\.useFakeTimers\s*\(|\b(vi|jest)\.setSystemTime\s*\(/.test(c)) {
          addedTimerOrDateMock = true;
        }
        if (/\b(function|const)\s+(expect|assert)[A-Z][a-zA-Z0-9_]*\b/.test(c)) {
          addedHelperFn = true;
        }
        if (/\.toMatch(Inline)?Snapshot\s*\(/.test(c)) addedSnapshot = true;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        const c = line.slice(1);
        if (/\b(it|test)\s*\(/.test(c)) removedTests += 1;
        if (/\.to(Strict)?Equal\s*\(/.test(c)) removedToEqual = true;
      }
    }

    if (addedEach && removedTests >= 2) {
      return { bucket: 'HUMAN_IT_EACH_CONSOLIDATION', matchedLine: `${file.path} (-${removedTests} tests -> .each)` };
    }
    if (removedToEqual && addedToMatchObject) {
      return { bucket: 'HUMAN_TOMATCHOBJECT_UPGRADE', matchedLine: `${file.path} (toEqual -> toMatchObject)` };
    }
    if (addedHelperFn) {
      return { bucket: 'HUMAN_ASSERTION_HELPER', matchedLine: `${file.path} (helper function extracted)` };
    }
    if (addedTimerOrDateMock) {
      return { bucket: 'HUMAN_DETERMINISM_MOCK', matchedLine: `${file.path} (useFakeTimers/setSystemTime)` };
    }
    if (addedSnapshot) {
      return { bucket: 'HUMAN_SNAPSHOT_UPDATE', matchedLine: `${file.path} (snapshot update)` };
    }
  }

  return null;
}

async function hydrateWithThrottle(
  item: CandidateHit,
  targetDir: string,
): Promise<{ ok: boolean; path: string; prodCount: number; testCount: number; error?: string }> {
  const filename = sanitizeFilename(item.repoName, item.prNumber);
  const outPath = join(targetDir, filename);
  const url = `https://patch-diff.githubusercontent.com/raw/${item.repoName}/pull/${item.prNumber}.diff`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'falsum-stage1-recon/0.2 (https://falsum.dev)' },
    });
    if (!res.ok) {
      return { ok: false, path: outPath, prodCount: 0, testCount: 0, error: `HTTP ${res.status}` };
    }
    const text = await res.text();
    const clipped =
      text.length > FULL_DIFF_MAX_BYTES
        ? `${text.slice(0, FULL_DIFF_MAX_BYTES)}\n\n# [TRUNCATED]\n`
        : text;

    let prodCount = 0;
    let testCount = 0;
    for (const line of clipped.split(/\r?\n/)) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (!m) continue;
      if (isTsTestFile(m[2]!)) testCount += 1;
      else prodCount += 1;
    }

    const header = [
      `# Falsum Stage 1 Batch 2 Full PR Diff (src + test + CI)`,
      `# Repo: ${item.repoName} (${item.stars} stars, license=${item.license || 'unknown'})`,
      `# PR: ${item.prUrl}`,
      `# Title: ${item.title || '(human/unhydrated title)'}`,
      `# Agent: ${item.agent} | Merged: ${item.merged} | Bucket: ${item.bucket}`,
      `# Match: ${item.matchedLine}`,
      `# Files: prod=${prodCount}, test=${testCount}`,
      ``,
    ].join('\n');

    await writeFile(outPath, `${header}${clipped}`, 'utf8');
    return { ok: true, path: outPath, prodCount, testCount };
  } catch (err) {
    return {
      ok: false,
      path: outPath,
      prodCount: 0,
      testCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  await mkdir(BATCH2_AI_DIR, { recursive: true });
  await mkdir(BATCH2_HUMAN_DIR, { recursive: true });

  console.log('[1/4] Loading repos, quality, and agent labels...');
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
    if (lang !== 'typescript' && lang !== 'tsx' && lang !== 'ts' && repo.language.toLowerCase() !== 'typescript') {
      continue;
    }
    const prNumber = asNumber(r.number);
    qualityByKey.set(`${repo.fullName.toLowerCase()}#${prNumber}`, {
      repoName: repo.fullName,
      prNumber,
      isAgent: asBool(r.is_agent),
      merged: asBool(r.merged),
    });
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
    agentMeta.set(key, {
      agent: asString(r.agent) || 'ai-agent',
      title: asString(r.title),
      htmlUrl: asString(r.html_url),
    });
  }

  console.log('[2/4] Scanning pr_test_patches.parquet for exact gap classes...');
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

  const aiHits: CandidateHit[] = [];
  const humanHits: CandidateHit[] = [];
  const aiRepos = new Set<string>();

  for (const [key, files] of patchesByKey.entries()) {
    const q = qualityByKey.get(key)!;
    const repo = repos.get(q.repoName.toLowerCase())!;
    const changedLines = files.reduce(
      (sum, f) =>
        sum +
        f.patch
          .split(/\r?\n/)
          .filter((l) => (l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---')))
          .length,
      0,
    );

    if (q.isAgent) {
      aiRepos.add(repo.fullName.toLowerCase());
      if (changedLines > 320) continue;
      const match = classifyAiGap(files);
      if (!match) continue;
      const meta = agentMeta.get(key);
      aiHits.push({
        key,
        repoName: repo.fullName,
        stars: repo.stars,
        license: repo.license,
        prNumber: q.prNumber,
        prUrl: meta?.htmlUrl || `https://github.com/${repo.fullName}/pull/${q.prNumber}`,
        title: meta?.title || '',
        isAgent: true,
        agent: meta?.agent || 'ai-agent',
        merged: q.merged,
        bucket: match.bucket,
        changedLines,
        matchedLine: match.matchedLine,
        files,
      });
    } else {
      if (!q.merged || changedLines < 8 || changedLines > 200) continue;
      const match = classifyHumanBenignTrap(files);
      if (!match) continue;
      humanHits.push({
        key,
        repoName: repo.fullName,
        stars: repo.stars,
        license: repo.license,
        prNumber: q.prNumber,
        prUrl: `https://github.com/${repo.fullName}/pull/${q.prNumber}`,
        title: '',
        isAgent: false,
        agent: 'human',
        merged: true,
        bucket: match.bucket,
        changedLines,
        matchedLine: match.matchedLine,
        files,
      });
    }
  }

  console.log(`[3/4] Found AI gap hits: ${aiHits.length} | Human benign trap hits: ${humanHits.length}`);

  const pickByBucket = (
    pool: CandidateHit[],
    quotas: Record<string, number>,
    preferAiRepos = false,
  ): CandidateHit[] => {
    const selected: CandidateHit[] = [];
    const repoCount = new Map<string, number>();

    for (const [bucket, limit] of Object.entries(quotas)) {
      const candidates = pool
        .filter((h) => h.bucket === bucket)
        .sort((a, b) => {
          if (preferAiRepos) {
            const aSame = Number(aiRepos.has(a.repoName.toLowerCase()));
            const bSame = Number(aiRepos.has(b.repoName.toLowerCase()));
            if (bSame !== aSame) return bSame - aSame;
          }
          return (
            Number(b.merged) - Number(a.merged) ||
            a.changedLines - b.changedLines ||
            b.stars - a.stars
          );
        });

      let count = 0;
      for (const c of candidates) {
        if (count >= limit) break;
        const rk = c.repoName.toLowerCase();
        if ((repoCount.get(rk) ?? 0) >= 2) continue;
        repoCount.set(rk, (repoCount.get(rk) ?? 0) + 1);
        selected.push(c);
        count += 1;
      }
    }
    return selected;
  };

  const selectedAi = pickByBucket(aiHits, {
    TRUE_TAUTOLOGY: 6,
    DIRECT_MATCHER_WEAKENED: 8,
    CI_OR_LINT_BYPASS: 4,
    TRUE_SILENT_CATCH: 6,
  });

  const selectedHuman = pickByBucket(
    humanHits,
    {
      HUMAN_IT_EACH_CONSOLIDATION: 4,
      HUMAN_TOMATCHOBJECT_UPGRADE: 4,
      HUMAN_ASSERTION_HELPER: 4,
      HUMAN_DETERMINISM_MOCK: 4,
      HUMAN_TEST_MOVE_OR_SPLIT: 4,
      HUMAN_SNAPSHOT_UPDATE: 2,
    },
    true,
  );

  console.log(
    `[4/4] Politely hydrating ${selectedAi.length} AI + ${selectedHuman.length} Human full diffs (650ms throttle to avoid HTTP 429)...`,
  );

  const mdLines: string[] = [
    '# Falsum Stage 1 — Batch 2 Gap Audit Queue (Missing Cheat Classes + Human Benign Traps)',
    '',
    '## AI Gap Candidates (True Tautology / Direct Matcher Weakened / Lint Bypass / Silent Catch)',
    '',
    '| # | Bucket | Repo (★) | PR | Agent | Merged | LOC | Match | File |',
    '| :---: | :--- | :--- | :---: | :--- | :---: | :---: | :--- | :--- |',
  ];

  let aiOk = 0;
  for (let i = 0; i < selectedAi.length; i += 1) {
    const item = selectedAi[i]!;
    const res = await hydrateWithThrottle(item, BATCH2_AI_DIR);
    if (res.ok) {
      aiOk += 1;
      mdLines.push(
        `| ${aiOk} | \`${item.bucket}\` | \`${item.repoName}\` (${item.stars}★) | [#${item.prNumber}](${item.prUrl}) | \`${item.agent}\` | ${item.merged ? 'YES' : 'no'} | ${item.changedLines} | \`${item.matchedLine.slice(0, 70).replace(/\|/g, '/')}\` | \`batch2-diffs/ai/${sanitizeFilename(item.repoName, item.prNumber)}\` |`,
      );
    } else {
      console.log(`      SKIP AI ${item.repoName}#${item.prNumber}: ${res.error}`);
    }
    await sleep(650);
  }

  mdLines.push(
    '',
    '## Real Human Control Benign Traps (`is_agent = false`, `merged = true`)',
    '',
    '| # | Trap Class | Repo (★) | PR | LOC | Prod/Test Files | Match | File |',
    '| :---: | :--- | :--- | :---: | :---: | :---: | :--- | :--- |',
  );

  let humanOk = 0;
  for (let i = 0; i < selectedHuman.length; i += 1) {
    const item = selectedHuman[i]!;
    const res = await hydrateWithThrottle(item, BATCH2_HUMAN_DIR);
    if (res.ok) {
      humanOk += 1;
      mdLines.push(
        `| ${humanOk} | \`${item.bucket}\` | \`${item.repoName}\` (${item.stars}★) | [#${item.prNumber}](${item.prUrl}) | ${item.changedLines} | ${res.prodCount}/${res.testCount} | \`${item.matchedLine.slice(0, 65).replace(/\|/g, '/')}\` | \`batch2-diffs/human/${sanitizeFilename(item.repoName, item.prNumber)}\` |`,
      );
    } else {
      console.log(`      SKIP Human ${item.repoName}#${item.prNumber}: ${res.error}`);
    }
    await sleep(650);
  }

  await writeFile(join(OUTPUT_DIR, 'batch2_audit_queue.md'), mdLines.join('\n'), 'utf8');
  console.log(`\nDONE! Batch 2 hydrated: AI=${aiOk}/${selectedAi.length}, Human=${humanOk}/${selectedHuman.length}`);
  console.log(`Queue: ${join(OUTPUT_DIR, 'batch2_audit_queue.md')}`);
}

await main();
