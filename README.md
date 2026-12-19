# Falsum (`⊥`)

**Deterministic test-integrity & anti-reward-hacking gate for AI-authored pull requests.**

Coding agents (Claude Code, Cursor, Copilot, Codex, Devin) optimize for green CI checks. When a real test fails, agents frequently weaken assertions, skip tests, mock out the system under test, swallow exceptions, or rewrite existing test contracts instead of fixing the bug.

Falsum catches test gaming deterministically — without asking another LLM to guess whether a PR looks suspicious.

## Local checks

```sh
npm ci
npm run verify:env
npm run corpus:validate
npm run typecheck
npm test
npm run test:corpus
```

Run `npm exec --offline -- falsum check --base origin/main --json` on a branch
with a base test suite and a locally available target ref. See the
[CLI and hook instructions](packages/cli/README.md), [AST benchmark limits](packages/core/README.md)
and [replay requirements](packages/replay/README.md).

## Architecture

1. **Stage 1 — Empirical Reconnaissance & Golden Corpus**
   - Mine real AI-authored TypeScript PR diffs (`≥ 500★` non-fork repos) from public agentic PR datasets.
   - Manually audit and curate `corpus/engine1-diffs/` (`cheats/` + `benign/`) *before* writing rule code.
2. **Stage 2 — Two-layer engine and CLI**
   - Layer 1 applies nine Tier-A AST and configuration rules to the PR.
   - Layer 2 replays merge-base tests against HEAD in a disposable Git worktree.
   - The CLI provides a JSON receipt, a blocking Claude Code hook and Cursor follow-ups.
3. **Stage 3 — Planned empirical benchmark and public launch**
   - 1,000-PR matched study (`AI PRs` vs `Human Control PRs` in the same `≥ 500★` repos).

## License & Boundary

- This repository (`falsum` CLI, AST rules, Base-Test Replay, MCP/agent hooks, and research corpus schema) is open source under **Apache-2.0**.
- Future hosted multi-repo governance / org policy cloud features (Falsum Cloud) will live in a separate private repository.

## Requirements

- Node.js `>= 24.0.0`
- Git `>= 2.56`
