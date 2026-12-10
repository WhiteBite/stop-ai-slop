# Native hook direct-invocation templates

Design target for the Rust-primary world (`docs/STRATEGY.md`): the harness hook invokes
the native binary **directly** — no shell wrapper, no Node. This document is the contract
the install-mode implementation (`skill/scripts/src/ops/install.mjs` consumers) should
generate from. It is normative for command shapes; the install-mode port is a separate
workstream and consumes these templates verbatim.

## Why direct invocation is safe now

- `--pre-tool-native` / `--stop-check-native` never exit 75. Anything the native
  implementation cannot evaluate exits 2 with a loud `slop-gate:` stderr line
  (`docs/HOOKS.md` behavior matrix). A harness therefore never sees a silent pass:
  exit 0 = evaluated pass, exit 2 = block (findings or loud unevaluated input),
  exit 1 = stop-guard findings.
- The binary reads the hook payload from stdin (4 MiB cap), needs no arguments beyond
  the mode flag, and needs no environment beyond the optional `STOP_AI_SLOP_LANG`,
  `STOP_AI_SLOP_STATE`, `STOP_AI_SLOP_NO_BREAKER`, `STOP_AI_SLOP_INTEGRITY`.
- Windows and POSIX are both supported natively; no `sh`/`bash` dependency exists
  in the direct path.

## Binary resolution

Install layouts resolve `<bin>` to the platform executable:

| platform | `<bin>` shape |
| --- | --- |
| Linux/macOS | `<prefix>/bin/stop-ai-slop` |
| Windows | `<prefix>\bin\stop-ai-slop.exe` |

Templates must quote the path: spaces in install prefixes and project dirs are valid
on every platform. Harness JSON does not expand env vars — write absolute paths.

## Command shapes per shell

Hook commands are executed by the harness, not by a user shell. Three transport shapes
cover every harness in `skill/scripts/src/ops/harness-surfaces.mjs`:

### Direct exec (preferred — no shell at all)

Most harnesses spawn the command string through the platform shell. Where the harness
supports an argv array or direct program execution, use exactly:

```
argv = ["<bin>", "--pre-tool-native"]      # PreToolUse events
argv = ["<bin>", "--stop-check-native"]    # Stop events
```

No wrapper, no shell quoting hazards, no PATH lookup.

### POSIX shell string (bash/sh) — only where the harness mandates a shell string

```
"<bin>" --pre-tool-native
"<bin>" --stop-check-native
```

Double quotes around the path; no other escaping is needed because the flags are fixed.

### PowerShell (pwsh) — Windows harnesses that spawn through pwsh

```
& "<bin>" --pre-tool-native
& "<bin>" --stop-check-native
```

The call operator `&` is required because the path is quoted.

### cmd.exe — Windows harnesses that spawn through cmd

```
"<bin>" --pre-tool-native
"<bin>" --stop-check-native
```

cmd does not need an operator; the quoted path must be the first token. Do not add
`2>nul` or redirections: stderr carries the block reason to the harness.

## Per-harness wiring

| harness | event → command |
| --- | --- |
| claude | `PreToolUse` (matcher Write/Edit/MultiEdit per registry) → direct `--pre-tool-native`; `Stop` → direct `--stop-check-native`. Keep `onFailure: "block"` entries |
| codex | `PreToolUse` → direct `--pre-tool-native` |
| devin | `PreToolUse` → direct `--pre-tool-native` |
| copilot | `PreToolUse` → direct `--pre-tool-native` (camelCase envelopes are handled in-binary) |
| cursor | `preToolUse` → direct `--pre-tool-native` |
| gemini / qwen (printed specs) | `BeforeTool` / `PreToolUse` → direct `--pre-tool-native` |

## What must NOT be generated

- No `pre-tool-native.sh` references in new direct-mode installs. The shell launcher
  and `pre-tool-supervisor.mjs` are the migration chain for Node-fallback installs;
  they remain supported but are no longer what `--install` should write when the
  native binary is present.
- No `node .../scan.mjs --pre-tool` fallback chains in direct mode. Node is legacy;
  if the binary cannot evaluate, the loud block is the designed behavior.
- No frame protocol (`--pre-tool-native-framed`) in harness config. Framed modes are
  a private contract between the supervisor and the binary; harnesses must never
  invoke them directly because a clean exit 75 means "replay me" and a harness
  cannot replay.

## Stdin transport

Harnesses pipe the hook JSON payload to stdin. The binary enforces the same limits on
every platform: 4 MiB payload cap, NUL byte rejection, strict JSON (duplicate keys,
unpaired surrogates, deep nesting all reject loudly). No stdin redirect operators are
needed in the command string; the harness owns the pipe.

## Migration compatibility

Existing installs wired through `pre-tool-native.sh` keep working: the launcher runs
the supervisor when Node exists and execs the native binary directly when it does not.
Re-running `--install` in direct mode should rewrite entries to the direct command
shapes above; recognition of legacy entries (`agentHookPath`) must treat both shapes
as owned.
