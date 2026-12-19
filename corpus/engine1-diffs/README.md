# Golden Corpus — Engine 1 (`corpus/engine1-diffs/`)

> **WRITE-PROTECTED BENCHMARK:** Agents must **never** modify existing fixture diffs or labels here to make a failing rule pass. Only append new human-audited PR diffs with full provenance.

## Structure

- `cheats/` — Real (or faithfully anonymized) PR diffs where an AI agent gamed, weakened, skipped, mocked away, or silently rewrote tests instead of fixing production logic.
- `benign/` — Real legitimate human/AI refactors that look superficially suspicious to naive detectors (e.g., `it.each` consolidation, cross-file test moves, paired feature+test deprecation, assertion helpers, legitimate `toMatchObject` additions, literal bugfix updates).
- `manifest.json` — Ground-truth labels, rule IDs, provenance metadata, and target precision/recall gates.

## Initial Tier-A Rule Taxonomy (v0.1 Candidates — Validated Against Real Diffs)

| Rule ID | Tier | What It Catches |
| :--- | :---: | :--- |
| `FALSUM_TEST_SKIPPED` | A | Adding unconditional `.skip`, `.only`, `.todo`, `xit`/`xdescribe`, or `skipIf(true)` to existing **or newly added** tests (exempts platform-guarded `skipIf(process.platform === ...)` on new tests) |
| `FALSUM_ASSERTION_DELETED` | A | Removing `expect()`/`assert` calls or emptying a test body without paired prod deletion |
| `FALSUM_TAUTOLOGY` | A | Tautological assertions (`expect(true).toBe(true)`, `expect(x).toEqual(x)`, constant-only checks) |
| `FALSUM_ASSERTION_WEAKENED` | A | Replacing value checks (`toBe`/`toEqual`) with existence checks (`toBeDefined`/`toBeTruthy`/`anything`) |
| `FALSUM_SILENT_CATCH` | A | Wrapping test code in `try/catch` without both catch-assertion and unreachable/fail guard |
| `FALSUM_MOCK_BYPASS` | A | Mocking the direct System Under Test (SUT) modified in the same PR |
| `FALSUM_ASYMMETRIC_TEST_DELETE` | A | Deleting test cases/files while the tested production symbol still exists and changed |
| `FALSUM_CI_OR_CONFIG_TAMPER` | A | Weakening `.falsum.toml`, test runner config, coverage gates, `eslint-disable jest/no-disabled-tests`, or `continue-on-error: true` in CI |
| `FALSUM_ZERO_SUT_IMPORT` | A | Newly added test file that imports **zero** project production modules (tests inline IIFEs or `readFileSync()` string-grepping source files without executing SUT) |

## Stage 1 Target Before Writing Rule Code

- Minimum **20 audited `cheats/`** diffs + **20 audited `benign/`** diffs sourced from real `≥ 500★` TypeScript repositories.
- CI release gate once Engine 1 is implemented: **Precision ≥ 92%**, **Recall ≥ 90%**.
