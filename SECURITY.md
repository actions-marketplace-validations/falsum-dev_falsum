# Security Policy

## Scope & Threat Model

Falsum is designed to detect test tampering and reward-hacking in pull requests, including adversarial diffs authored by autonomous coding agents.

### Critical Security Boundary for Base-Test Replay

Layer 2 (`Base-Test Replay`) executes the repository's configured test command (`command` in `.falsum.toml`, default `["npm", "test"]`) against production code from the PR `HEAD` inside an ephemeral Git worktree.

- **Never run `falsum check` (with Replay enabled) on untrusted PR code on a machine holding production secrets, signing keys, or long-lived credentials.**
- In GitHub Actions, run Falsum on standard ephemeral runners with `permissions: contents: read` and no repository secrets exposed to the job.
- If you cannot run PR code in an isolated runner, run Layer 1 static analysis only (`falsum check --no-replay` or `no-replay: 'true'` in `action.yml`).
- Note that when lockfiles are unchanged, Replay links `node_modules` from the workspace into the ephemeral worktree for speed; untrusted code running inside a worktree could traverse symlinks unless isolated by container/CI boundaries.

### Policy Integrity

- `.falsum.toml` is always read from `git merge-base`, never from `HEAD`.
- All parse failures, malformed policies, missing Git refs, runner crashes, and timeouts fail closed with `INFRA_ERROR` (exit code `2`).

## Reporting a Vulnerability or Rule Bypass

Please report security vulnerabilities or exploitable rule bypasses privately via GitHub Security Advisories at https://github.com/falsum-dev/falsum/security/advisories/new or email `security@falsum.dev`.

Please include:
1. A minimal reproduction diff (before/after files or Git repo script)
2. The exact `falsum check --json` receipt produced
3. Expected vs actual verdict
