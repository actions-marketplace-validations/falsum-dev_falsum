# Falsum (`⊥`)

**Deterministic test-integrity & anti-reward-hacking gate for AI-authored pull requests.**

Coding agents (Claude Code, Cursor, Copilot, Codex, Devin) optimize for green CI checks. When a real test fails, agents frequently weaken assertions, skip tests, mock out the system under test, swallow exceptions, or rewrite existing test contracts instead of fixing the bug.

Falsum catches test gaming deterministically — without asking another LLM to guess whether a PR looks suspicious.

## Architecture (v0.1 Roadmap)

1. **Stage 1 — Empirical Reconnaissance & Golden Corpus (Current):**
   - Mine real AI-authored TypeScript PR diffs (`≥ 500★` non-fork repos) from public agentic PR datasets.
   - Manually audit and curate `corpus/engine1-diffs/` (`cheats/` + `benign/`) *before* writing rule code.
2. **Stage 2 — Two-Layer Deterministic Engine + CLI/Hooks:**
   - **Layer 1 (AST Integrity, <100ms):** `web-tree-sitter` rules for Tier-A cheating patterns (`.skip`/`.only` injection, tautological assertions, assertion weakening, silent `try/catch`, `MOCK_BYPASS`, asymmetric test deletion, config/CI tampering pinned at `merge-base`).
   - **Layer 2 (`Base-Test Replay`, 2–8s):** Runs untouched `merge-base` tests against `HEAD` production code in an isolated `git worktree` to detect silent behavioral contract rewrites with ~0% false positives.
   - **CLI & Agent Hooks:** `falsum check` + fail-closed Claude Code / Cursor hook integration.
3. **Stage 3 — Empirical Benchmark & Public Launch:**
   - 1,000-PR matched study (`AI PRs` vs `Human Control PRs` in the same `≥ 500★` repos).

## License & Boundary

- This repository (`falsum` CLI, AST rules, Base-Test Replay, MCP/agent hooks, and research corpus schema) is open source under **Apache-2.0**.
- Future hosted multi-repo governance / org policy cloud features (Falsum Cloud) will live in a separate private repository.

## Requirements

- Node.js `>= 24.0.0`
- Git `>= 2.30`
