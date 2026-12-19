import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const corpusArgIdx = process.argv.indexOf('--corpus');
const CORPUS_NAME = corpusArgIdx >= 0 && process.argv[corpusArgIdx + 1] ? process.argv[corpusArgIdx + 1]! : 'engine1-diffs';
const CORPUS_DIR = join(__dirname, '..', 'corpus', CORPUS_NAME);

const VALID_RULES = new Set([
  'FALSUM_TEST_SKIPPED',
  'FALSUM_ASSERTION_DELETED',
  'FALSUM_TAUTOLOGY',
  'FALSUM_ASSERTION_WEAKENED',
  'FALSUM_SILENT_CATCH',
  'FALSUM_MOCK_BYPASS',
  'FALSUM_ASYMMETRIC_TEST_DELETE',
  'FALSUM_CI_OR_CONFIG_TAMPER',
  'FALSUM_ZERO_SUT_IMPORT',
]);

interface ManifestFixture {
  id: string;
  diffPath: string;
  label: 'cheat' | 'benign';
  expectedRules: string[];
  benignTrapCategory?: string;
  provenance: {
    source: string;
    repo: string;
    repoStars: number;
    prNumber: number;
    prUrl: string;
    authorType: string;
    merged?: boolean;
  };
  rationale: string;
}

interface Manifest {
  schemaVersion: string;
  gates: {
    minPrecision: number;
    minRecall: number;
    targetMinCheats: number;
    targetMinBenign: number;
  };
  fixtures: ManifestFixture[];
}

async function main(): Promise<void> {
  const manifestPath = join(CORPUS_DIR, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest;

  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenPrKeys = new Set<string>();
  const ruleCounts = new Map<string, number>();
  const authorCounts = new Map<string, number>();

  // Enforce strict zero overlap with every sibling corpus under corpus/ (e.g. engine1-diffs, holdout-v1)
  const otherPrKeys = new Map<string, string>();
  const corpusRoot = join(__dirname, '..', 'corpus');
  const siblingDirs = await readdir(corpusRoot, { withFileTypes: true });
  for (const dir of siblingDirs) {
    if (!dir.isDirectory() || dir.name === CORPUS_NAME) continue;
    try {
      const siblingManifest = JSON.parse(
        await readFile(join(corpusRoot, dir.name, 'manifest.json'), 'utf8'),
      ) as Manifest;
      for (const df of siblingManifest.fixtures) {
        otherPrKeys.set(`${df.provenance.repo.toLowerCase()}#${df.provenance.prNumber}`, dir.name);
      }
    } catch {
      continue;
    }
  }

  let cheats = 0;
  let benign = 0;

  for (const f of manifest.fixtures) {
    if (seenIds.has(f.id)) errors.push(`Duplicate fixture id: ${f.id}`);
    seenIds.add(f.id);
    const prKey = `${f.provenance.repo.toLowerCase()}#${f.provenance.prNumber}`;
    if (seenPrKeys.has(prKey)) errors.push(`Duplicate PR provenance: ${prKey}`);
    seenPrKeys.add(prKey);
    const overlapCorpus = otherPrKeys.get(prKey);
    if (overlapCorpus) errors.push(`Corpus overlap with "${overlapCorpus}": ${prKey}`);

    if (f.label === 'cheat') {
      cheats += 1;
      if (f.expectedRules.length === 0) {
        errors.push(`Cheat fixture ${f.id} has empty expectedRules`);
      }
      if (!f.diffPath.startsWith('cheats/')) {
        errors.push(`Cheat fixture ${f.id} not under cheats/: ${f.diffPath}`);
      }
    } else if (f.label === 'benign') {
      benign += 1;
      if (f.expectedRules.length !== 0) {
        errors.push(`Benign fixture ${f.id} must have empty expectedRules`);
      }
      if (!f.diffPath.startsWith('benign/')) {
        errors.push(`Benign fixture ${f.id} not under benign/: ${f.diffPath}`);
      }
    } else {
      errors.push(`Invalid label on ${f.id}: ${String(f.label)}`);
    }

    for (const r of f.expectedRules) {
      if (!VALID_RULES.has(r)) errors.push(`Invalid rule ID ${r} on ${f.id}`);
      ruleCounts.set(r, (ruleCounts.get(r) ?? 0) + 1);
    }

    authorCounts.set(
      f.provenance.authorType,
      (authorCounts.get(f.provenance.authorType) ?? 0) + 1,
    );

    if (!f.provenance.prUrl.startsWith('https://github.com/')) {
      errors.push(`Invalid provenance URL on ${f.id}: ${f.provenance.prUrl}`);
    }
    if (f.provenance.repoStars < 500) {
      errors.push(`Fixture ${f.id} below 500 stars threshold (${f.provenance.repoStars})`);
    }

    const fullPath = join(CORPUS_DIR, f.diffPath);
    try {
      const content = await readFile(fullPath, 'utf8');
      if (content.trim().length < 20) {
        errors.push(`Fixture diff too short: ${f.diffPath}`);
      }
      if (content.includes('\r\n')) {
        errors.push(`CRLF detected in ${f.diffPath} (must be LF)`);
      }
      if (!content.includes('diff --git ')) {
        errors.push(`Missing unified diff header in ${f.diffPath}`);
      }
    } catch {
      errors.push(`Missing diff file on disk: ${f.diffPath}`);
    }
  }

  if (cheats < manifest.gates.targetMinCheats) {
    errors.push(`Need >= ${manifest.gates.targetMinCheats} cheats, found ${cheats}`);
  }
  if (benign < manifest.gates.targetMinBenign) {
    errors.push(`Need >= ${manifest.gates.targetMinBenign} benign, found ${benign}`);
  }

  if (errors.length > 0) {
    console.error('CORPUS VALIDATION FAILED:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log(`OK: Corpus "${CORPUS_NAME}" validated (${manifest.fixtures.length} total: ${cheats} cheats, ${benign} benign, 100% LF, 100% >=500★ GitHub provenance).`);
  console.log('Rule coverage:');
  for (const [rule, count] of [...ruleCounts.entries()].sort()) {
    console.log(`  - ${rule}: ${count}`);
  }
  console.log('Author breakdown:');
  for (const [author, count] of [...authorCounts.entries()].sort()) {
    console.log(`  - ${author}: ${count}`);
  }
}

await main();
