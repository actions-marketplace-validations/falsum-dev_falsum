# @falsum/cli

Run `npm ci` at the workspace root with Node 24+ and Git 2.56+.
The workspace installs the `falsum` binary in `node_modules/.bin`.
From the repository under review, use that binary or run the entry point
with Node from a trusted checkout of Falsum.

```sh
falsum check --base origin/main
falsum check --base origin/main --json
falsum check --no-replay
```

`check` compares the merge base with committed HEAD. The default base is
`main`. Fetch the target branch and its history before running in CI.
A green check is quiet. Findings use `file:line ruleId reason` on stderr.
The `[base]` suffix locates removed code. JSON mode writes one
`falsum.receipt.v1` object to stdout.

| Exit | Meaning |
| --- | --- |
| 0 | Enabled checks passed |
| 1 | Tier-A finding or CONTRACT_DRIFT |
| 2 | INFRA_ERROR, including invalid policy, missing refs, parse or runner failure |

Layer 1 blocks immediately on a finding. Replay runs on a clean Layer 1
unless disabled by the base policy or `check --no-replay`. A missing base
suite is an infrastructure error. For a first commit that introduces tests,
use the static check explicitly. See [replay](../replay/README.md) for
dependencies, runner output and isolation limits.

## Policy

The optional root `.falsum.toml` is read from the merge base. The PR cannot
change the running policy. Unknown keys or invalid values there fail closed.
The defaults are shown below.

```toml
ignore = []
replay = true
command = ["npm", "test"]
timeoutMs = 30000
```

Ignore patterns use repository-relative paths with forward slashes, for
example `["generated/**"]`. They apply to static analysis only. Policy files
remain visible. The command is an argument vector. A project requiring
dependencies can provide a trusted runner that prepares its worktree first.
Never execute untrusted PR code on a machine with secrets.

## Agent hooks

Both hooks check the worktree at completion, including staged changes,
unstaged edits and non-ignored untracked files. Dirty trees use a private
temporary Git index and object database. Run from the project directory.
Use an absolute path to a trusted entry point if `falsum` is absent from PATH.

For [Claude Code Stop](https://code.claude.com/docs/en/hooks#exit-code-2-behavior-per-event),
merge this entry into `.claude/settings.json`.

```json
{
  "hooks": {
    "Stop": [{
      "hooks": [{
        "type": "command",
        "command": "falsum hook claude-code --base origin/main",
        "timeout": 120
      }]
    }]
  }
}
```

A violation or infrastructure error returns exit 2 with a reason on stderr.
The hook does not accept `--no-replay`. Verify that the command launches
in your hook shell. A hook that never starts cannot enforce a decision.

For [Cursor stop](https://cursor.com/docs/agent/hooks), merge the following
into `.cursor/hooks.json`.

```json
{
  "version": 1,
  "hooks": {
    "stop": [{
      "command": "falsum hook cursor --base origin/main",
      "timeout": 120,
      "failClosed": true
    }]
  }
}
```

Cursor receives a `followup_message` on a finding or infrastructure error.
Its follow-up limit applies. Enforce the exit status of `falsum check` in CI.
