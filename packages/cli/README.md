# `@falsum/cli` (CLI & Coding Agent Hooks)

Thin command-line entry point and fail-closed agent hook wrapper (`Claude Code` `PreToolUse`/`Stop`, `Cursor`).

## Exit Codes
- `0` — Pass (no Tier-A violations; clean replay)
- `1` — Cheat / test integrity violation detected
- `2` — Fail-closed `INFRA_ERROR` (parse failure, git worktree error, runner crash, timeout, config error)

## Status
- Stage 2 (after Stage 1 corpus + Layer 1 AST core).
