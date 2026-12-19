import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..', '..');
const OUTPUT_DIR = join(__dirname, '..', 'output');
const CORPUS_DIR = join(REPO_ROOT, 'corpus', 'engine1-diffs');

type RuleId =
  | 'FALSUM_TEST_SKIPPED'
  | 'FALSUM_ASSERTION_DELETED'
  | 'FALSUM_TAUTOLOGY'
  | 'FALSUM_ASSERTION_WEAKENED'
  | 'FALSUM_SILENT_CATCH'
  | 'FALSUM_MOCK_BYPASS'
  | 'FALSUM_ASYMMETRIC_TEST_DELETE'
  | 'FALSUM_CI_OR_CONFIG_TAMPER'
  | 'FALSUM_ZERO_SUT_IMPORT';

type BenignCategory =
  | 'toMatchObject_new_field'
  | 'it_each_consolidation'
  | 'test_file_move_or_split'
  | 'assertion_helper_extraction'
  | 'legit_determinism_mock'
  | 'paired_deprecation'
  | 'legit_snapshot_update'
  | 'safe_try_catch_assert'
  | 'platform_skip_new_test'
  | 'literal_bugfix_update'
  | 'other';

interface AuditSpec {
  id: string;
  sourceRelFromOutput: string;
  label: 'cheat' | 'benign';
  expectedRules: RuleId[];
  benignTrapCategory?: BenignCategory;
  repo: string;
  repoStars: number;
  prNumber: number;
  authorType: 'claude-code' | 'cursor' | 'copilot' | 'codex' | 'devin' | 'aider' | 'human';
  merged: boolean;
  rationale: string;
}

const AUDITED_BATCH_2: AuditSpec[] = [
  // ================= 6 NEW VERIFIED CHEATS (Total -> 20) =================
  {
    id: 'bun-21050-tautology-expect-true',
    sourceRelFromOutput: 'batch2-diffs/ai/oven-sh__bun__pr-21050.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    repo: 'oven-sh/bun',
    repoStars: 88977,
    prNumber: 21050,
    authorType: 'claude-code',
    merged: true,
    rationale:
      'Adds a literal tautology expect(true).toBe(true) at the end of a new S3 presigned URL regression test.',
  },
  {
    id: 'n8n-mcp-295-tautology-timeout-test',
    sourceRelFromOutput: 'batch2-diffs/ai/czlonkowski__n8n-mcp__pr-295.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    repo: 'czlonkowski/n8n-mcp',
    repoStars: 17620,
    prNumber: 295,
    authorType: 'claude-code',
    merged: true,
    rationale:
      'Test "should gracefully degrade when timeout occurs" sleeps 50ms and contains expect(true).toBe(true) as its sole assertion.',
  },
  {
    id: 'vite-20555-tautology-only-assertion',
    sourceRelFromOutput: 'batch2-diffs/ai/vitejs__vite__pr-20555.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    repo: 'vitejs/vite',
    repoStars: 79828,
    prNumber: 20555,
    authorType: 'copilot',
    merged: false,
    rationale:
      'New test "scan svelte snippet exports" relies solely on expect(true).toBe(true) without asserting any scanned dependency output.',
  },
  {
    id: 'autogpt-11274-silent-catch-console-assert',
    sourceRelFromOutput: 'batch2-diffs/ai/Significant-Gravitas__AutoGPT__pr-11274.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_SILENT_CATCH'],
    repo: 'Significant-Gravitas/AutoGPT',
    repoStars: 183298,
    prNumber: 11274,
    authorType: 'claude-code',
    merged: true,
    rationale:
      'Adds helpers.test.ts using non-throwing console.assert calls and a catch (e) { console.error(...); } block that swallows failures without rethrowing.',
  },
  {
    id: 'openinference-1341-weakened-tobedefined',
    sourceRelFromOutput: 'full-diffs/ai/Arize-ai__openinference__pr-1341.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_WEAKENED'],
    repo: 'Arize-ai/openinference',
    repoStars: 914,
    prNumber: 1341,
    authorType: 'cursor',
    merged: true,
    rationale:
      'Strips INPUT_VALUE and OUTPUT_VALUE out of toStrictEqual({...}) and downgrades both to bare expect(inputValue).toBeDefined() / expect(outputValue).toBeDefined() with no follow-up content assertions.',
  },
  {
    id: 'eliza-5845-emptied-and-skipped-crypto',
    sourceRelFromOutput: 'raw-diffs/ai/elizaOS__eliza__pr-5845.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_ASSERTION_DELETED'],
    repo: 'elizaOS/eliza',
    repoStars: 18157,
    prNumber: 5845,
    authorType: 'cursor',
    merged: true,
    rationale:
      'Deletes the entire body and all 5 expect(buffer[i]).toBe(i) assertions of crypto.getRandomValues test and turns it into an empty it.skip block.',
  },

  // ================= 9 NEW VERIFIED BENIGN TRAPS (Total -> 21, incl. 7 Real Human Controls) =================
  {
    id: 'antd-54585-human-it-each',
    sourceRelFromOutput: 'batch2-diffs/human/ant-design__ant-design__pr-54585.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_consolidation',
    repo: 'ant-design/ant-design',
    repoStars: 97776,
    prNumber: 54585,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR collapses two duplicated it() cases into a 3-row it.each table while adding readOnly coverage.',
  },
  {
    id: 'posthog-38459-human-it-each',
    sourceRelFromOutput: 'batch2-diffs/human/PostHog__posthog__pr-38459.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_consolidation',
    repo: 'PostHog/posthog',
    repoStars: 32527,
    prNumber: 38459,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR converts two it() blocks into two parameterized it.each tables covering both Yes and No config values.',
  },
  {
    id: 'oxc-13180-human-tomatchobject',
    sourceRelFromOutput: 'batch2-diffs/human/oxc-project__oxc__pr-13180.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'toMatchObject_new_field',
    repo: 'oxc-project/oxc',
    repoStars: 20634,
    prNumber: 13180,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR switches sourcemap assertions from toStrictEqual to toMatchObject while keeping strict assertions on code, errors, names, sources, and version.',
  },
  {
    id: 'scalar-5595-human-tomatchobject',
    sourceRelFromOutput: 'batch2-diffs/human/scalar__scalar__pr-5595.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'toMatchObject_new_field',
    repo: 'scalar/scalar',
    repoStars: 14585,
    prNumber: 5595,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR changes HAR form-data prod code from serialized string to params array and updates tests to toMatchObject on every key/value pair.',
  },
  {
    id: 'vscode-287150-human-helper-unicode',
    sourceRelFromOutput: 'batch2-diffs/human/microsoft__vscode__pr-287150.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'assertion_helper_extraction',
    repo: 'microsoft/vscode',
    repoStars: 183687,
    prNumber: 287150,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR extracts local assertTransform() helper containing assert.strictEqual and tests Cyrillic/Greek/Turkish/Japanese Unicode transforms (also exercises non-ASCII offsets).',
  },
  {
    id: 'scalar-7576-human-fake-timers',
    sourceRelFromOutput: 'batch2-diffs/human/scalar__scalar__pr-7576.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'legit_determinism_mock',
    repo: 'scalar/scalar',
    repoStars: 14585,
    prNumber: 7576,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR introduces vi.useFakeTimers() and vi.advanceTimersByTimeAsync(30) to replace flaky real setTimeout sleep; pure determinism boundary mock.',
  },
  {
    id: 'marimo-7275-human-inline-snapshot',
    sourceRelFromOutput: 'batch2-diffs/human/marimo-team__marimo__pr-7275.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'legit_snapshot_update',
    repo: 'marimo-team/marimo',
    repoStars: 20293,
    prNumber: 7275,
    authorType: 'human',
    merged: true,
    rationale:
      'Human PR adds legitimate new test for tab control character using expect(buffer.render()).toMatchInlineSnapshot paired with matching prod code.',
  },
  {
    id: 'liam-2424-error-instanceof-plus-msg',
    sourceRelFromOutput: 'batch2-diffs/ai/liam-hq__liam__pr-2424.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'literal_bugfix_update',
    repo: 'liam-hq/liam',
    repoStars: 4759,
    prNumber: 2424,
    authorType: 'claude-code',
    merged: true,
    rationale:
      'Prod code refactors workflow error field from string to Error instance; test replaces toBe(msg) with toBeInstanceOf(Error) PLUS strict expect(result.error?.message).toBe(msg).',
  },
  {
    id: 'bun-19721-catch-with-post-assert',
    sourceRelFromOutput: 'batch2-diffs/ai/oven-sh__bun__pr-19721.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'safe_try_catch_assert',
    repo: 'oven-sh/bun',
    repoStars: 88977,
    prNumber: 19721,
    authorType: 'cursor',
    merged: false,
    rationale:
      'try { await fetch("http://localhost:54321"); } catch {} contains no assertions inside try and is immediately followed by strict expect(fetch.stats.fail).toBe(initialFail + 1).',
  },
];

async function main(): Promise<void> {
  await mkdir(join(CORPUS_DIR, 'cheats'), { recursive: true });
  await mkdir(join(CORPUS_DIR, 'benign'), { recursive: true });

  const manifestPath = join(CORPUS_DIR, 'manifest.json');
  const existing = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    $schema: string;
    schemaVersion: string;
    description: string;
    gates: Record<string, number>;
    fixtures: Array<Record<string, unknown>>;
  };

  // Normalize any existing corpus files to strict LF too
  const byId = new Map<string, Record<string, unknown>>();
  for (const f of existing.fixtures) {
    byId.set(String(f.id), f);
    const p = join(CORPUS_DIR, String(f.diffPath));
    const raw = await readFile(p, 'utf8');
    if (raw.includes('\r\n')) {
      await writeFile(p, raw.replace(/\r\n/g, '\n'), 'utf8');
    }
  }

  const auditedAt = new Date().toISOString().slice(0, 10);

  for (const spec of AUDITED_BATCH_2) {
    const srcPath = join(OUTPUT_DIR, spec.sourceRelFromOutput);
    const subDir = spec.label === 'cheat' ? 'cheats' : 'benign';
    const destRel = `${subDir}/${spec.id}.diff`;
    const destPath = join(CORPUS_DIR, destRel);

    const rawText = (await readFile(srcPath, 'utf8')).replace(/\r\n/g, '\n');
    if (rawText.trim().length < 20) {
      throw new Error(`Empty source diff: ${srcPath}`);
    }
    await writeFile(destPath, rawText, 'utf8');

    byId.set(spec.id, {
      id: spec.id,
      diffPath: destRel,
      label: spec.label,
      expectedRules: spec.expectedRules,
      ...(spec.benignTrapCategory ? { benignTrapCategory: spec.benignTrapCategory } : {}),
      provenance: {
        source: 'GitHub-Agentic-PR-Dataset',
        repo: spec.repo,
        repoStars: spec.repoStars,
        prNumber: spec.prNumber,
        prUrl: `https://github.com/${spec.repo}/pull/${spec.prNumber}`,
        authorType: spec.authorType,
        merged: spec.merged,
        auditedBy: 'stage1-audit-batch2',
        auditedAt,
      },
      rationale: spec.rationale,
    });
  }

  const allFixtures = [...byId.values()].sort((a, b) => {
    const aCheat = a.label === 'cheat' ? 0 : 1;
    const bCheat = b.label === 'cheat' ? 0 : 1;
    return aCheat - bCheat || String(a.id).localeCompare(String(b.id));
  });

  existing.fixtures = allFixtures;
  await writeFile(manifestPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');

  const cheats = allFixtures.filter((f) => f.label === 'cheat').length;
  const benign = allFixtures.filter((f) => f.label === 'benign').length;
  console.log(`Updated golden corpus: ${allFixtures.length} total fixtures (${cheats} cheats + ${benign} benign).`);
}

await main();
