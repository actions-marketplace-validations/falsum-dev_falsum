# @falsum/replay

`replay({cwd, base, command, timeoutMs})` pins HEAD and the merge base to commit
IDs. A detached temporary worktree receives the base suite, including deleted
tests, snapshots and test directories. HEAD-only tests are removed. Production
files and module exports come from HEAD. The default `npm test` uses scripts
from the base package. A custom command is an argv array, with no shell expansion.

The runner has a 30 second default timeout. Node TAP, Node spec, Jest and Vitest
style reports are recognized. A failing assertion with a failed test and exit 1
yields CONTRACT_DRIFT. Missing evidence of executed tests, unrecognized output,
runner errors, timeouts and Git or cleanup failures yield INFRA_ERROR.
A failing base assertion can also indicate a deliberate change or a flaky test.

The worktree isolates files only. Run untrusted code in a disposable worker
without secrets. This adapter never installs dependencies or links to the
caller's node_modules. Supply a trusted command that prepares dependencies
inside the worktree if needed. A missing runner fails closed.
