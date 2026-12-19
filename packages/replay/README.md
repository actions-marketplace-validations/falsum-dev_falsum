# `@falsum/replay` (Layer 2: Base-Test Replay)

Runs untouched `merge-base` test files against `HEAD` production code inside an isolated ephemeral `git worktree` (2–8s).

## Why Layer 2 Exists
AST rules catch obvious test weakening, skips, tautologies, and direct SUT mocks, while `Base-Test Replay` catches **silent behavioral contract rewrites** (e.g., an AI agent changing `expect(res.status).toBe(403)` to `expect(res.status).toBe(200)`) with near-zero false positives and zero brittle Vite/Vitest internals.

## Status
- Stage 2 (after Stage 1 corpus + Layer 1 AST core).
