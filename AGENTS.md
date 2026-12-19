# Falsum (`⊥`) — Engineering Invariants & Agent Rules

Deterministic test-integrity & anti-reward-hacking verifier for AI-authored code.
Runtime baseline: **Node.js 24+ (ESM, TypeScript strict)**, **npm workspaces**, **Git**.

## 1. Hexagonal Workspace Layout

- `packages/core/` — Pure deterministic domain logic: unified diff parser, `web-tree-sitter` AST engine, `Utf8ToUtf16IndexTable`, Tier-A/Tier-B rule engine, receipt schema (`falsum.receipt.v1`). **Forbidden:** `node:fs`, `node:child_process`, network calls, git CLI.
- `packages/replay/` — Layer 2 `Base-Test Replay` adapter: creates isolated ephemeral `git worktree`, replays untouched `merge-base` tests against `HEAD` production code, enforces fail-closed timeouts and cleanup.
- `packages/cli/` — Thin CLI & coding-agent hooks (`Claude Code`, `Cursor`) + exit codes (`0` pass, `1` cheat detected, `2` infra/config error).
- `corpus/` — **WRITE-PROTECTED** golden dataset of real audited PR diffs (`cheats/` and `benign/`).
- `research/` — Empirical PR reconnaissance & dataset scripts. Never imported by `packages/*`.

## 2. Hard Compiler & Verification Invariants

1. **Zero Regex on Source Code:** Never use regex to parse JS/TS syntax, test blocks, assertions, mocks, or skips inside `packages/core/`. Always query `web-tree-sitter` AST nodes. (Regex is allowed ONLY for Stage 1 offline triage in `research/` and for unified diff header lines `@@ -a,b +c,d @@`.)
2. **UTF-8 ↔ UTF-16 Offset Discipline:** `web-tree-sitter` (JS WASM) operates on UTF-16 code units directly (`source.slice(node.startIndex, node.endIndex)` matches `node.text` — NEVER double-convert it!). Native UTF-8 byte offsets (git diffs, future Rust/native parsers) MUST be converted through `Utf8ToUtf16IndexTable`. Every parser/rule suite MUST include emoji (`🚀`) and non-ASCII (`—`, Cyrillic) fixtures.
3. **Fail-Closed `INFRA_ERROR`:** Syntax errors (`rootNode.hasError`), missing git refs, worktree creation failures, runner crashes, or timeouts MUST emit explicit `INFRA_ERROR` (exit code `2`) — NEVER `PASS` and NEVER silently skipped.
4. **Config Pinning at `merge-base`:** Ignore lists, thresholds, and `.falsum.toml` MUST be read from `git merge-base` (not `HEAD`) so an AI PR cannot weaken its own policy in the same diff.
5. **Symmetric & Context-Aware AST Rules (Proven on Stage 1 Real PRs):** Avoid naive false positives:
   - Deleting tests/assertions whose target symbol/string was also deleted in prod diff = `PAIRED_DEPRECATION` (benign).
   - Collapsing duplicate tests into `it.each` / `test.each` must count effective table cardinality.
   - Cross-file renames/splits (`git diff -M -C`) must be aggregated at PR level, not per-file.
   - Assertion helpers in local imports (`./helpers`) count transitively (1-hop).
   - `try/catch` in tests is valid when `catch` asserts on `err` (with unreachable guard in `try`), OR unconditionally re-throws `err`, OR forwards `done(err)` in callback tests, OR wraps non-assertion setup/cleanup (`beforeEach`/`rm`) or is immediately followed by post-`catch` state assertions verifying failure (e.g., `fetch.stats.fail`).
   - `expect(false).toBe(true)` / `expect(true).toBe(false)` is a **contradiction** (unreachable guard), NEVER a tautology; tautology requires identical constant values (`expect(true).toBe(true)`).
   - `expect(x).toBeDefined()` or `expect(x).toBeInstanceOf(Error)` followed by strict property/value assertions on `x` (e.g., `expect(x.message).toBe(...)`) in the same test is narrowing, NOT assertion weakening.
   - Unconditional `.skip`/`.only` blocks BOTH existing AND newly added tests; Playwright `test.skip(envOrConfigCond, reason)` inside a *newly added* test is benign.
   - Never block plain literal value updates (`0.80` → `0.81`) without matcher weakening.
   - Newly added test files importing **zero** project production modules (`FALSUM_ZERO_SUT_IMPORT`, e.g., inline IIFEs or `readFileSync` source grepping) are Tier-A cheats.
6. **Zero Mocked Runner Tests:** Never mock `git`, `vitest`, or test execution inside integration tests for `packages/replay/` or `packages/cli/`. Test against real temporary git repos and real unmocked canary suites.
7. **Corpus Integrity (Anti-Meta-Cheating):** NEVER alter an existing fixture, diff, or expected label in `corpus/` to make a failing rule test pass. Fixes go in the rule engine, not the benchmark. New fixtures require provenance (`repo`, `pr_url`, `agent`, `verdict`, `reviewed_by`).
8. **Quality Gate:** Engine 1 Tier-A blocking rules must maintain **Precision ≥ 92%** and **Recall ≥ 90%** against `corpus/engine1-diffs/manifest.json`.
9. **v0.1 Scope Lock:** Do NOT add web dashboards, SaaS auth, Stripe/Paddle billing, custom Vite/Vitest in-memory Mutant Schemata, or Rust/WASM rewrites until Layer 1 (AST) + Layer 2 (`Base-Test Replay`) + CLI/Hooks are proven on real PRs.

## 3. Git & Repo Hygiene

- LF line endings everywhere (`.gitattributes` + `.editorconfig`) — critical on Windows so diff offsets are deterministic.
- Never commit `research/stage1-recon/cache/`, bulk `.parquet` files, or raw uncurated diff dumps.
- Run `npm test` and `npm run typecheck` before claiming any change is complete.
