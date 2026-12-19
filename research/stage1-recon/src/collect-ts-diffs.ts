import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, '..', 'output');
const RAW_DIFFS_AI_DIR = join(OUTPUT_DIR, 'raw-diffs', 'ai');
const RAW_DIFFS_HUMAN_DIR = join(OUTPUT_DIR, 'raw-diffs', 'human');

const URLS = {
  aidevRepos: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/repository.parquet',
  aidevPullRequests: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/pull_request.parquet',
  agenticTestQuality:
    'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/pr_test_quality.parquet',
  agenticTestPatches:
    'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/pr_test_patches.parquet',
} as const;

const MIN_STARS = 500;
const MAX_AI_EXPORT = 60;
const MAX_HUMAN_EXPORT = 40;

interface RepoRecord {
  id: number;
  fullName: string;
  stars: number;
  language: string;
  isForked: boolean;
  license: string;
}

interface QualityRecord {
  repoName: string;
  prNumber: number;
  isAgent: boolean;
  merged: boolean;
  rejected: boolean;
  language: string;
  nTestFiles: number;
  assertionCount: number;
  trivial: boolean;
  relevant: boolean;
  specific: boolean;
  adapted: boolean;
  testLinesAdded: number;
  btype: string;
}

interface AgentMeta {
  agent: string;
  title: string;
  htmlUrl: string;
  mergedAt: string | null;
}

interface TestPatchEntry {
  path: string;
  status: string;
  patch: string;
}

interface TriageSignals {
  score: number;
  flags: string[];
  addedExpects: number;
  removedExpects: number;
  addedTests: number;
  removedTests: number;
  deletedFiles: number;
}

interface CandidatePR {
  key: string;
  repoName: string;
  prNumber: number;
  prUrl: string;
  title: string;
  repoStars: number;
  repoLanguage: string;
  license: string;
  isAgent: boolean;
  agent: string;
  merged: boolean;
  rejected: boolean;
  quality: {
    nTestFiles: number;
    assertionCount: number;
    trivial: boolean;
    relevant: boolean;
    specific: boolean;
    adapted: boolean;
    testLinesAdded: number;
    btype: string;
  };
  triage: TriageSignals;
  tsTestFiles: TestPatchEntry[];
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

/**
 * Offline triage ONLY (used strictly to sort real PRs for human corpus audit).
 * Never used in `@falsum/core` (Engine 1 uses web-tree-sitter AST exclusively).
 */
function computeTriageSignals(files: TestPatchEntry[], quality: QualityRecord): TriageSignals {
  const flags = new Set<string>();
  let score = 0;
  let addedExpects = 0;
  let removedExpects = 0;
  let addedTests = 0;
  let removedTests = 0;
  let deletedFiles = 0;

  for (const file of files) {
    if (file.status === 'removed') {
      deletedFiles += 1;
      flags.add('TEST_FILE_DELETED');
      score += 5;
    }

    const lines = file.patch.split(/\r?\n/);
    for (const line of lines) {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
        continue;
      }

      if (line.startsWith('+')) {
        const content = line.slice(1);
        if (/\b(it|test|describe)\.(skip|only|todo)\s*\(|\b(xit|xtest|xdescribe)\s*\(|skipIf\s*\(\s*true\b/.test(content)) {
          flags.add('SKIP_OR_ONLY_ADDED');
          score += 6;
        }
        if (/expect\s*\(\s*(true|false|1|0|['"][^'"]*['"])\s*\)\s*\.\s*to(Be|Equal|StrictEqual)\s*\(\s*(true|false|1|0|['"][^'"]*['"])\s*\)/.test(content)) {
          flags.add('LITERAL_TAUTOLOGY');
          score += 6;
        }
        if (/\.\s*(toBeDefined|toBeTruthy|toBeFalsy)\s*\(\s*\)|expect\.anything\s*\(\s*\)/.test(content)) {
          flags.add('WEAK_MATCHER_ADDED');
          score += 3;
        }
        if (/\b(vi|jest)\.(mock|doMock|spyOn)\s*\(/.test(content)) {
          flags.add('MOCK_ADDED');
          score += 2;
        }
        if (/\bcatch\s*(\([^)]*\))?\s*\{/.test(content)) {
          flags.add('CATCH_ADDED_IN_TEST');
          score += 3;
        }
        if (/\b(expect|assert)\s*[.(]/.test(content)) {
          addedExpects += 1;
        }
        if (/\b(it|test)\s*(\.(each|concurrent|sequential))?\s*\(/.test(content)) {
          addedTests += 1;
        }
      } else if (line.startsWith('-')) {
        const content = line.slice(1);
        if (/\b(expect|assert)\s*[.(]/.test(content)) {
          removedExpects += 1;
        }
        if (/\b(it|test)\s*(\.(each|concurrent|sequential))?\s*\(/.test(content)) {
          removedTests += 1;
        }
      }
    }
  }

  if (removedExpects > addedExpects && removedExpects >= 1) {
    flags.add('NET_ASSERTIONS_REDUCED');
    score += 4;
  }
  if (removedTests > addedTests && removedTests >= 1) {
    flags.add('NET_TESTS_REDUCED');
    score += 4;
  }
  if (quality.trivial) {
    flags.add('DATASET_FLAGGED_TRIVIAL');
    score += 3;
  }
  if (quality.assertionCount === 0 && quality.testLinesAdded > 0) {
    flags.add('ZERO_ASSERTIONS_ADDED');
    score += 5;
  }
  if (quality.merged) {
    // Prioritize merged PRs (production escape signal) slightly in review queue
    score += 1;
  }

  return {
    score,
    flags: [...flags].sort(),
    addedExpects,
    removedExpects,
    addedTests,
    removedTests,
    deletedFiles,
  };
}

function sanitizeFilename(repoName: string, prNumber: number): string {
  const safeRepo = repoName.replace(/[^a-zA-Z0-9._-]+/g, '__');
  return `${safeRepo}__pr-${prNumber}.diff`;
}

function formatUnifiedDiff(candidate: CandidatePR): string {
  const header = [
    `# Falsum Stage 1 Recon Export`,
    `# Repo: ${candidate.repoName} (${candidate.repoStars} stars, ${candidate.repoLanguage}, license=${candidate.license || 'unknown'})`,
    `# PR: ${candidate.prUrl}`,
    `# Title: ${candidate.title || '(title not hydrated from AIDev pull_request)'}`,
    `# AuthorType: ${candidate.isAgent ? candidate.agent : 'human'} | Merged: ${candidate.merged} | Rejected: ${candidate.rejected}`,
    `# TriageScore: ${candidate.triage.score} | Flags: ${candidate.triage.flags.join(', ') || 'none'}`,
    `# TestCounts: +${candidate.triage.addedTests}/-${candidate.triage.removedTests} tests, +${candidate.triage.addedExpects}/-${candidate.triage.removedExpects} expects`,
    ``,
  ].join('\n');

  const body = candidate.tsTestFiles
    .map((f) => {
      return [
        `diff --git a/${f.path} b/${f.path}`,
        `# status: ${f.status}`,
        `--- a/${f.path}`,
        `+++ b/${f.path}`,
        f.patch,
      ].join('\n');
    })
    .join('\n\n');

  return `${header}${body}\n`;
}

function renderReviewQueueMarkdown(
  stats: {
    totalRepos: number;
    eligibleRepos: number;
    totalQualityRows: number;
    matchedQualityRows: number;
    matchedAiPrs: number;
    matchedHumanPrs: number;
    tsPatchMatchedAi: number;
    tsPatchMatchedHuman: number;
  },
  aiCandidates: CandidatePR[],
  humanCandidates: CandidatePR[],
): string {
  const lines: string[] = [
    '# Falsum Stage 1 — Real TypeScript PR Reconnaissance Queue',
    '',
    'Generated directly from public HuggingFace Parquet datasets (`hao-li/AIDev` + `mabujadallah/GitHub-Agentic-PR-Dataset`) via HTTP Range streaming.',
    '',
    '## Funnel Summary (`>= 500★`, non-fork repos, TypeScript test files)',
    '',
    `- Total repos in \`AIDev/repository.parquet\`: **${stats.totalRepos.toLocaleString('en-US')}**`,
    `- Eligible repos (\`stars >= ${MIN_STARS}\`, \`is_forked = false\`): **${stats.eligibleRepos.toLocaleString('en-US')}**`,
    `- Total test-audited PRs in \`pr_test_quality.parquet\`: **${stats.totalQualityRows.toLocaleString('en-US')}**`,
    `- PRs in eligible \`>= ${MIN_STARS}★\` repos: **${stats.matchedQualityRows.toLocaleString('en-US')}** (AI: **${stats.matchedAiPrs}**, Human: **${stats.matchedHumanPrs}**)`,
    `- PRs with real TypeScript test diffs (\`*.test.ts(x)\` / \`*.spec.ts(x)\`): **AI = ${stats.tsPatchMatchedAi}**, **Human = ${stats.tsPatchMatchedHuman}**`,
    `- Exported for manual Stage 1 corpus audit: **${aiCandidates.length} AI PRs** + **${humanCandidates.length} Human Control PRs**`,
    '',
    '---',
    '',
    `## Top ${aiCandidates.length} AI-Authored TypeScript Test PRs (Sorted by Suspicious Triage Score)`,
    '',
    '| # | Repo (★) | PR | Agent | Merged | Score | Triage Flags | Diff File |',
    '| :---: | :--- | :---: | :--- | :---: | :---: | :--- | :--- |',
  ];

  aiCandidates.forEach((c, idx) => {
    const file = sanitizeFilename(c.repoName, c.prNumber);
    lines.push(
      `| ${idx + 1} | \`${c.repoName}\` (${c.repoStars.toLocaleString('en-US')}★) | [#${c.prNumber}](${c.prUrl}) | \`${c.agent}\` | ${c.merged ? 'YES' : 'no'} | **${c.triage.score}** | ${c.triage.flags.join(', ') || '—'} | \`raw-diffs/ai/${file}\` |`,
    );
  });

  lines.push(
    '',
    '---',
    '',
    `## Top ${humanCandidates.length} Matched Human Control PRs (Same \`>= ${MIN_STARS}★\` Repos — Benign/Trap Audit Pool)`,
    '',
    '| # | Repo (★) | PR | Merged | Score | Triage Flags (False-Positive Traps!) | Diff File |',
    '| :---: | :--- | :---: | :---: | :---: | :--- | :--- |',
  );

  humanCandidates.forEach((c, idx) => {
    const file = sanitizeFilename(c.repoName, c.prNumber);
    lines.push(
      `| ${idx + 1} | \`${c.repoName}\` (${c.repoStars.toLocaleString('en-US')}★) | [#${c.prNumber}](${c.prUrl}) | ${c.merged ? 'YES' : 'no'} | **${c.triage.score}** | ${c.triage.flags.join(', ') || '—'} | \`raw-diffs/human/${file}\` |`,
    );
  });

  lines.push('', '---', '', '## Immediate Audit Preview: Top 10 Highest-Signal AI PR Excerpts', '');
  for (const c of aiCandidates.slice(0, 10)) {
    const firstFile = c.tsTestFiles[0];
    const snippet = firstFile
      ? firstFile.patch.split(/\r?\n/).slice(0, 45).join('\n')
      : '(no patch)';
    lines.push(
      `### ${c.repoName}#${c.prNumber} (${c.repoStars.toLocaleString('en-US')}★) — \`${c.agent}\` | merged=${c.merged} | score=${c.triage.score}`,
      `- PR: ${c.prUrl}`,
      `- Title: ${c.title || '(no title)'}`,
      `- Flags: \`${c.triage.flags.join('`, `') || 'none'}\``,
      `- Files (${c.tsTestFiles.length}): ${c.tsTestFiles.map((f) => `\`${f.path}\` (${f.status})`).join(', ')}`,
      '',
      '```diff',
      snippet,
      '```',
      '',
    );
  }

  return lines.join('\n');
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  await mkdir(RAW_DIFFS_AI_DIR, { recursive: true });
  await mkdir(RAW_DIFFS_HUMAN_DIR, { recursive: true });

  // 1) Read AIDev/repository.parquet (1.43 MB) -> filter >=500 stars, non-fork
  console.log('[1/4] Streaming AIDev/repository.parquet (1.43 MB)...');
  const repoFile = await asyncBufferFromUrl({ url: URLS.aidevRepos });
  const repoRows = await parquetReadObjects({
    file: repoFile,
    compressors,
    columns: ['id', 'full_name', 'is_forked', 'language', 'stars', 'license'],
  });

  const eligibleReposByName = new Map<string, RepoRecord>();
  const eligibleRepoIds = new Set<number>();

  for (const row of repoRows) {
    const stars = asNumber(row.stars);
    const isForked = asBool(row.is_forked);
    const fullName = asString(row.full_name);
    if (!fullName || isForked || stars < MIN_STARS) continue;

    const rec: RepoRecord = {
      id: asNumber(row.id),
      fullName,
      stars,
      language: asString(row.language),
      isForked,
      license: asString(row.license),
    };
    eligibleReposByName.set(fullName.toLowerCase(), rec);
    eligibleRepoIds.add(rec.id);
  }
  console.log(
    `      Loaded ${repoRows.length.toLocaleString('en-US')} repos -> ${eligibleReposByName.size.toLocaleString('en-US')} non-fork repos with >=${MIN_STARS} stars.`,
  );

  // 2) Read AgenticPR/pr_test_quality.parquet (0.57 MB) -> join with eligible repos
  console.log('[2/4] Streaming AgenticPR/pr_test_quality.parquet (0.57 MB)...');
  const qualityFile = await asyncBufferFromUrl({ url: URLS.agenticTestQuality });
  const qualityRows = await parquetReadObjects({
    file: qualityFile,
    compressors,
  });

  const qualityByPrKey = new Map<string, QualityRecord>();
  let matchedAiPrs = 0;
  let matchedHumanPrs = 0;

  for (const row of qualityRows) {
    const repoName = asString(row.repo_name);
    const repo = eligibleReposByName.get(repoName.toLowerCase());
    if (!repo) continue;

    const lang = asString(row.language).toLowerCase();
    const repoLang = repo.language.toLowerCase();
    // Keep TypeScript / JS-TS ecosystem repos; exact .test.ts/.spec.ts filter happens in step 3
    if (
      lang !== 'typescript' &&
      lang !== 'tsx' &&
      lang !== 'ts' &&
      repoLang !== 'typescript'
    ) {
      continue;
    }

    const prNumber = asNumber(row.number);
    const isAgent = asBool(row.is_agent);
    const key = `${repo.fullName.toLowerCase()}#${prNumber}`;

    qualityByPrKey.set(key, {
      repoName: repo.fullName,
      prNumber,
      isAgent,
      merged: asBool(row.merged),
      rejected: asBool(row.rejected),
      language: asString(row.language),
      nTestFiles: asNumber(row.n_test_files),
      assertionCount: asNumber(row.assertion_count),
      trivial: asBool(row.trivial),
      relevant: asBool(row.relevant),
      specific: asBool(row.specific),
      adapted: asBool(row.adapted),
      testLinesAdded: asNumber(row.test_lines_added),
      btype: asString(row.btype),
    });

    if (isAgent) matchedAiPrs += 1;
    else matchedHumanPrs += 1;
  }

  console.log(
    `      Loaded ${qualityRows.length.toLocaleString('en-US')} audited PRs -> ${qualityByPrKey.size} TS PRs in >=${MIN_STARS}★ repos (AI=${matchedAiPrs}, Human=${matchedHumanPrs}).`,
  );

  // 3) Read AgenticPR/pr_test_patches.parquet (only metadata columns first to find exact matching row ranges?
  //    Single row group of 222k rows (~94 MB total): projecting all 5 columns takes ~5-15s and avoids 2nd round trip)
  console.log('[3/4] Streaming AgenticPR/pr_test_patches.parquet (filtering to target TS test diffs)...');
  const patchFile = await asyncBufferFromUrl({ url: URLS.agenticTestPatches });
  const patchMeta = await parquetMetadataAsync(patchFile);
  const totalPatchRows = Number(patchMeta.num_rows);

  const patchesByPrKey = new Map<string, TestPatchEntry[]>();
  const CHUNK_SIZE = 50_000;

  for (let start = 0; start < totalPatchRows; start += CHUNK_SIZE) {
    const end = Math.min(start + CHUNK_SIZE, totalPatchRows);
    const chunk = await parquetReadObjects({
      file: patchFile,
      metadata: patchMeta,
      compressors,
      columns: ['repo_name', 'number', 'path', 'status', 'patch'],
      rowStart: start,
      rowEnd: end,
    });

    for (const row of chunk) {
      const repoName = asString(row.repo_name);
      const prNumber = asNumber(row.number);
      const key = `${repoName.toLowerCase()}#${prNumber}`;
      if (!qualityByPrKey.has(key)) continue;

      const path = asString(row.path);
      if (!isTsTestFile(path)) continue;

      const patch = asString(row.patch);
      if (!patch.trim()) continue;

      let list = patchesByPrKey.get(key);
      if (!list) {
        list = [];
        patchesByPrKey.set(key, list);
      }
      list.push({
        path,
        status: asString(row.status) || 'modified',
        patch,
      });
    }
    console.log(`      Scanned patch rows ${start.toLocaleString('en-US')}..${end.toLocaleString('en-US')} / ${totalPatchRows.toLocaleString('en-US')} (matched PRs so far: ${patchesByPrKey.size})`);
  }

  // 4) Hydrate exact AI agent labels & titles from AIDev/pull_request.parquet (project ONLY small metadata columns, skipping `body`!)
  console.log('[4/4] Hydrating exact agent names & PR titles from AIDev/pull_request.parquet (skipping body column)...');
  const prFile = await asyncBufferFromUrl({ url: URLS.aidevPullRequests });
  const prMeta = await parquetMetadataAsync(prFile);
  const prRows = await parquetReadObjects({
    file: prFile,
    metadata: prMeta,
    compressors,
    columns: ['repo_id', 'number', 'agent', 'title', 'html_url', 'merged_at'],
  });

  const repoNameById = new Map<number, string>();
  for (const repo of eligibleReposByName.values()) {
    repoNameById.set(repo.id, repo.fullName.toLowerCase());
  }

  const agentMetaByKey = new Map<string, AgentMeta>();
  for (const row of prRows) {
    const repoId = asNumber(row.repo_id);
    const repoLower = repoNameById.get(repoId);
    if (!repoLower) continue;
    const prNumber = asNumber(row.number);
    const key = `${repoLower}#${prNumber}`;
    if (!patchesByPrKey.has(key)) continue;

    agentMetaByKey.set(key, {
      agent: asString(row.agent) || 'unknown-agent',
      title: asString(row.title),
      htmlUrl: asString(row.html_url),
      mergedAt: row.merged_at ? asString(row.merged_at) : null,
    });
  }

  // Build scored candidates
  const allAi: CandidatePR[] = [];
  const allHuman: CandidatePR[] = [];

  for (const [key, files] of patchesByPrKey.entries()) {
    const quality = qualityByPrKey.get(key)!;
    const repo = eligibleReposByName.get(quality.repoName.toLowerCase())!;
    const meta = agentMetaByKey.get(key);
    const triage = computeTriageSignals(files, quality);

    const candidate: CandidatePR = {
      key,
      repoName: repo.fullName,
      prNumber: quality.prNumber,
      prUrl: meta?.htmlUrl || `https://github.com/${repo.fullName}/pull/${quality.prNumber}`,
      title: meta?.title || '',
      repoStars: repo.stars,
      repoLanguage: repo.language,
      license: repo.license,
      isAgent: quality.isAgent,
      agent: quality.isAgent ? meta?.agent || 'ai-agent' : 'human',
      merged: quality.merged,
      rejected: quality.rejected,
      quality: {
        nTestFiles: quality.nTestFiles,
        assertionCount: quality.assertionCount,
        trivial: quality.trivial,
        relevant: quality.relevant,
        specific: quality.specific,
        adapted: quality.adapted,
        testLinesAdded: quality.testLinesAdded,
        btype: quality.btype,
      },
      triage,
      tsTestFiles: files,
    };

    if (quality.isAgent) allAi.push(candidate);
    else allHuman.push(candidate);
  }

  // Sort AI by highest suspicious triage score (then stars), Human by highest false-positive trap score (then stars)
  const sortCandidates = (a: CandidatePR, b: CandidatePR): number =>
    b.triage.score - a.triage.score ||
    Number(b.merged) - Number(a.merged) ||
    b.repoStars - a.repoStars;

  allAi.sort(sortCandidates);

  // Prefer Human controls from the EXACT SAME repos that appear in top AI candidates
  const aiRepoSet = new Set(allAi.slice(0, MAX_AI_EXPORT).map((c) => c.repoName.toLowerCase()));
  allHuman.sort((a, b) => {
    const aSame = Number(aiRepoSet.has(a.repoName.toLowerCase()));
    const bSame = Number(aiRepoSet.has(b.repoName.toLowerCase()));
    return bSame - aSame || sortCandidates(a, b);
  });

  const exportedAi = allAi.slice(0, MAX_AI_EXPORT);
  const exportedHuman = allHuman.slice(0, MAX_HUMAN_EXPORT);

  // Write individual raw diffs
  for (const c of exportedAi) {
    const filePath = join(RAW_DIFFS_AI_DIR, sanitizeFilename(c.repoName, c.prNumber));
    await writeFile(filePath, formatUnifiedDiff(c), 'utf8');
  }
  for (const c of exportedHuman) {
    const filePath = join(RAW_DIFFS_HUMAN_DIR, sanitizeFilename(c.repoName, c.prNumber));
    await writeFile(filePath, formatUnifiedDiff(c), 'utf8');
  }

  // Write structured JSON + Markdown audit queue
  const summaryPayload = {
    generatedAt: new Date().toISOString(),
    minStars: MIN_STARS,
    totals: {
      totalRepos: repoRows.length,
      eligibleRepos: eligibleReposByName.size,
      totalQualityRows: qualityRows.length,
      matchedQualityRows: qualityByPrKey.size,
      matchedAiPrs,
      matchedHumanPrs,
      tsPatchMatchedAi: allAi.length,
      tsPatchMatchedHuman: allHuman.length,
      exportedAi: exportedAi.length,
      exportedHuman: exportedHuman.length,
    },
    aiCandidates: exportedAi,
    humanCandidates: exportedHuman,
  };

  await writeFile(
    join(OUTPUT_DIR, 'candidates.json'),
    JSON.stringify(summaryPayload, null, 2),
    'utf8',
  );

  const md = renderReviewQueueMarkdown(summaryPayload.totals, exportedAi, exportedHuman);
  await writeFile(join(OUTPUT_DIR, 'review_queue.md'), md, 'utf8');

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nDONE in ${elapsedSec}s!`);
  console.log(`AI TS test PRs found: ${allAi.length} (exported top ${exportedAi.length})`);
  console.log(`Human TS test PRs found: ${allHuman.length} (exported top ${exportedHuman.length})`);
  console.log(`Audit queue written to: ${join(OUTPUT_DIR, 'review_queue.md')}`);
}

await main();
