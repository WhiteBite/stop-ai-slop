# Hook failure semantics contract

Every hook path is fail-open or fail-closed **by design**, and every fail-open decision must be **loud** (stderr note and/or an audit record). Silent absence is the bug class this table pins. "Block" means nonzero exit that the host interprets as rejection; for PostToolUse/stdin-path nothing is blocked retroactively, but exit 2 is what delivers stderr to the model in Claude Code.

## Behavior matrix

| Path | crash / exception | timeout | missing binary / scanner | parse failure of input |
| --- | --- | --- | --- | --- |
| `--pre-tool` (PreToolUse) | exit 2 with `slop-gate:` stderr (fail-closed: an unevaluated edit must not pass silently) | no in-process deadline; host hook timeout applies — the native supervisor kills the scanner and the launcher's fallback chain decides | shell cannot start node → host-dependent nonzero/127; closed hooks block, open hooks pass loudly | invalid JSON payload → exit 2; **patch payload with marker but zero deltas** → exit 0 + stderr `could not evaluate patch payload, failing open` + audit `unevaluated`; **unknown tool name** (not read-only, no mutating arg shape) → exit 0 + stderr note + audit `unevaluated` |
| `--stdin-path` (PostToolUse) | exit 2 with `slop-gate:` stderr | same as pre-tool | git root lookup failure → exit 2 with clean `git root lookup failed` message (never a raw crash) | invalid JSON payload → exit 2; file vanished before scan → exit 0 + stderr `nothing scanned for <path>: file vanished`; file unreadable/oversize/binary → exit 0 + stderr note. Nothing is scanned silently anymore |
| pre-commit / commit-msg git hooks (shell template) | scanner crash exits 2 — propagates in both modes | no shell-level timeout; git or the host kills the hook | closed mode: any nonzero propagates (blocks). open mode: exit 1 without `slop-gate:` findings output or other nonzero ≠ 2 (missing scanner, missing node) → loud pass `commit allowed because hook-failure=open` | findings (exit 1 + `slop-gate:` output) block in **both** modes — open degrades infrastructure, never the gate itself; exit 2 (operational failure: bad config, git error) blocks in both modes, with an explanatory stderr line in open mode |
| `--stop-check` | exit 2 with error text | none in-process | same shell rules as commit-msg when wired through `--install` hooks | malformed stop payload is a scan input, not a protocol: unevaluable content produces findings or passes, transport errors exit 2 |

## Rationale

- **Fail-open is documented, not silent.** OpenHook degradation exists for laptops without node/npx access to the scanner. Every tolerated degradation prints a stderr line naming the cause and, where an audit log exists (`--pre-tool` plugin/CLI), appends an `unevaluated` record visible via `--audit`.
- **Parse failure is not absence.** A patch payload that contains `*** Begin Patch` but yields zero deltas means the parser could not read the edit (truncated, dialect variant, indented headers) — except when the patch is well-formed and simply touches no code lines (directives present, `*** End Patch` present). The same applies to JSON manifests (`drift/manifest-unparseable` advisory) and design token files (`ui/token-file-unparseable` advisory): an existing but unparseable file is reported, an absent file stays silent.
- **Exit 2 is never degraded**, even in `--hook-failure open`: it means the scan did not happen at all (operational failure), so there is no evidence either way. This is pinned by the self-test (`commit-msg-hook.mjs` open/closed exit 0/1/2 matrix) and documented in `docs/V3_SPEC.md`.
- Windows git subprocesses (`crates/slop-cli/src/git_process.rs` fallback) enforce the same 10 s deadline and output cap as the POSIX path; a hung git is killed instead of blocking the hook forever.
