# `@falsum/core` (Pure Domain & AST Engine)

Zero-I/O hexagonal core of Falsum.

## Strict Boundaries
- **Allowed:** Pure TypeScript logic, `web-tree-sitter` WASM AST parsing, unified diff parsing, `Utf8ToUtf16IndexTable`, Tier-A/Tier-B integrity rules, `falsum.receipt.v1` schema.
- **Forbidden:** `node:fs`, `node:child_process`, `git`, network calls, environment variables.

## Status
- Stage 1 (Current): Golden corpus collection (`corpus/engine1-diffs/`) comes *before* rule implementation.
- Stage 2 (Next): Implement `Utf8ToUtf16IndexTable` + unified diff parser + 8 Tier-A AST rules validated to Precision ≥ 92%, Recall ≥ 90% on real PR diffs.
