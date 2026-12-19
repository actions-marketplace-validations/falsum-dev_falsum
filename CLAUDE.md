# CLAUDE.md

Read and strictly follow [AGENTS.md](./AGENTS.md) before editing any file in this repository.

## Quick Rules Checklist
- Hexagonal boundary: `packages/core` has zero fs/git/network I/O.
- No regex code parsing in `packages/core` — `web-tree-sitter` AST only.
- Always map UTF-8 byte offsets to UTF-16 via `Utf8ToUtf16IndexTable`.
- Never swallow runner/parse errors into `PASS` — emit explicit `INFRA_ERROR`.
- Never edit existing fixtures or labels under `corpus/` to turn a red test green.
- Stay inside v0.1 scope (Stage 1 Data Recon → Layer 1 AST → Layer 2 Base-Test Replay → CLI/Hooks).
