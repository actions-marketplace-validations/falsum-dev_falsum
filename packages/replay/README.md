# @falsum/replay

Replay runs the merge-base suite against production code from the requested
tip in a temporary detached Git worktree. It restores runner settings,
test assets, one-hop local test helpers, package scripts and embedded
runner configs (`jest`/`vitest`/`mocha`/`ava`/`tap`/`babel`/`nyc`/`c8`). Other package
metadata, including exports, stays at the tip. A project without base tests
returns SKIPPED. A runner reporting zero tests returns INFRA_ERROR.

Root and nested package node_modules directories are linked into the worktree
when dependency lockfiles are unchanged. The links are removed before Git
cleanup. A changed lockfile disables reuse. Replay never installs dependencies.

The default command is `npm test`. Pass a custom argv array for other runners.
On Windows standard JS shims resolve to the entry script without invoking
a shell. TAP, Node spec, Jest and Vitest reports are recognized. A failing
assertion or broken export in a base test yields CONTRACT_DRIFT. Unknown
reports, crashes, timeouts and Git failures yield INFRA_ERROR. The default
timeout is 30 seconds plus a shutdown grace period of up to two seconds.

Run untrusted code in a disposable worker without secrets. Worktrees share
Git metadata, and writes through dependency links can modify the originals.
