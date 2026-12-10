# v4.0: remaining work

> **Strategy supersession (2026-05):** `docs/STRATEGY.md` is binding where this
> document conflicts with it. Rust is the target runtime and Node the legacy
> implementation — the migration items below are the mainline direction, not an
> optional experiment. Expansion freeze: no new rules, layers, adapters or
> harnesses beyond what is already in-tree.

Status of the working branch, not a release declaration. Today the supported npm/skill
entrypoint is still Node (`skill/scripts/scan.mjs`) and the Rust executable has not
reached parity; per `docs/STRATEGY.md` that relationship is a migration in progress —
Rust is the target runtime and Node freezes once parity is complete.
The native differential oracle passed all 55 cases.
This is not a completion percentage or proof of full parity.

## harness-kit integration

`skill/scripts/vendor/harness-kit/` already vendors `@whitebite/harness-kit`
2.0.0, including its registry, manifest and lock. The vendored manifest matches
the upstream v2.0.0 tag manifest. It is shipped inside `skill/`; it is deliberately
not an npm runtime dependency. `skill/scripts/src/ops/install.mjs` uses the kit
for registry paths, hook command inspection, JSON tokenization and path checks;
`doctor.mjs` uses its drift and marker readers. Project-owned installer code plans and
writes package, pre-commit, hook JSON and rules files. The self-test verifies vendored hashes and lock
consistency. Skill-copy and offline npm-install tests exercise hook installation;
12 installed files match the v1.10.5 baseline after the upgrade.

Installer writes are not transactional across surfaces: a later I/O error can
leave earlier files updated. Package updates use a same-directory temporary
file with bounded reads and best-effort version checks before rename. The
temporary file is created with mode 0600 (subject to umask), then set to the
final POSIX mode before rename. The 4 MiB limit and read-only refusal apply to
package.json; replacement preserves POSIX mode bits but may lose ACLs, xattrs
or file identity. This is not race-free and a crash may leave a temporary file.
Static preflight checks hook and rules targets for symlinks, hardlinks and
non-regular files; `--install` also checks package.json and pre-commit. Local POSIX tests cover symlinked files and parents,
hardlinks, conflicts and unsafe command paths. This is not race-free and does
not provide rollback; Windows behavior still requires a real platform run.
Cursor, Devin, Windsurf, Aider and Cline rules files with nonidentical contents
and modified Copilot blocks are preserved for manual review rather than
automatically upgraded. Rules targets are planned before writes and limited to
4 MiB for input and output. Invalid UTF-8 is skipped; Copilot files containing
NUL are skipped. A read-only Copilot file requiring an append aborts before
writes. Appends use best-effort version checks; new rules files are published
by exclusive hard link. Mode bits are preserved on POSIX, but replacement may
lose ACLs, xattrs or file identity. Crashes or cleanup errors may leave a
temporary file; a cleanup error after publication can report failure even
though the new file exists. There is no rollback across rules files. Modified
or older pre-commit marker blocks abort
`--install` before package changes and likewise require manual migration; exact
current blocks can switch `--strict` modes. Pre-commit reads and updated output
are limited to 4 MiB; invalid UTF-8, NUL and read-only files requiring a change
are refused. Existing hooks use a same-directory temporary file created with
mode 0600 (subject to umask), set to the final POSIX mode before publication,
and optimistic version checks, including for no-op installs. New hooks are
published by an exclusive hard link; filesystems that disallow hard links will
reject creation. On POSIX
only owner execute is added to existing mode bits. A new hook may be owner-only;
a crash or cleanup failure may leave a temporary file, and cleanup after
publication may fail even though the new hook exists. Replacement may lose
ACLs, xattrs or file identity. This is not a race-free permission boundary.
Agent hook JSON targets are planned before writing, limited to 4 MiB, and use
the same best-effort version checks and exclusive hard-link creation. A
read-only target requiring changes aborts the plan before writes. Merging
reserializes existing shared JSON and can change formatting or remove a BOM.
Duplicate keys and invalid UTF-8 are skipped; package.json instead aborts on
these errors. Doctor reads package.json, pre-commit and hook JSON with bounded
4 MiB snapshots and reports unsafe types, malformed UTF-8 and ambiguous JSON
or markers. Doctor also reads config and baseline with 4 MiB limits; OpenCode
plugin inspection visits at most 5000 directory entries, 256 regular .ts files
and 32 MiB in total (4 MiB per file), skipping symlink and non-regular entries
at enumeration. Config reads in other Node modes also use bounded snapshots.
Selected doctor Git and deslop probes now have child deadlines, but other
processes and descendants are not sandboxed. These checks are not an atomic
filesystem snapshot; races, metadata loss and partial multi-file writes remain.
See `docs/HARNESS_SUPPORT.md`.

The intended boundary keeps the JS harness-kit for installation and diagnostics;
an experimental POSIX launcher can use a user-supplied native binary for its
supported pre-tool and stop-guard subsets, replaying unsupported input to Node. The prompt-guard subset was cut in 56d7e8c. This is opt-in;
normal installations still use Node and there are no distributed binaries yet.

A registry entry is not the same as a tested end-to-end integration. Currently
`--install-hooks` writes Codex, Devin and Copilot hook files and prints Gemini
and Qwen snippets. Other surfaces have their own plugin, rules, MCP, skill or
manual flows. Coverage must be established per harness and per surface.

| Work | Current state | Completion criterion |
| --- | --- | --- |
| Inventory harness support | Inventory maps all 29 registry rows to known installer surfaces; doctor has read-only stale/invalid-config tests across four hook surfaces; product-version compatibility is unverified | Validate install modes, hook events, skills, rules and MCP against real harness versions |
| harness-kit upgrade | Vendored v2.0.0, tag manifest verified, 12 installer outputs match v1.10.5 on Linux; cross-platform CI pending | Confirm platform CI and real harness integration; maintain pinned vendor and goldens for later upgrades |
| Hook coexistence and ownership | Recognized scanner-like commands cause shared hook files to be preserved; existing nonidentical Copilot configs are preserved, and unrecognized foreign entries are retained | Add explicit ownership and safe migration/uninstall; recognition can miss variants, and writes are not transactional or race-free |
| Harness coverage | Hooks are not automatically installed for every registry row | Implement adapters only for verified surfaces, document print-only/manual fallbacks and test with real harness versions where available |
| Skill delivery | Copied skill and offline npm installation have smoke tests | Validate `skills.sh` and installed-artifact tests on all supported platforms |
| Rust/harness-kit boundary | JS kit remains responsible for installation/doctor; an opt-in POSIX native hook launcher replays unsupported inputs to Node | Complete protocol/config coverage, platform packaging and real harness validation before enabling native by default |

## Rust and release work

| Work | Current state | Completion criterion |
| --- | --- | --- |
| Core scanner, L1 and formats | Partial native port; differential L1/integrity CLI checks pass | Full Node parity, config, traversal, suppression, baseline, diff, generated files, encoding, exits and text/JSON/SARIF/agent outputs |
| Integrity | File and diff checks partially ported | Complete rules and adversarial/diff/config parity, including tampering and suppression cases |
| Drift | Native `--drift` covers imports and doc references; fixtures and four drift oracle cases pass | Broaden adversarial and cross-platform tests; address documented Node builtin and malformed-tsconfig differences |
| Architecture | Experimental native graph, cycles, layers, limits, capabilities and hotspots | Full parity and config, paths, diff, generated filtering, formats and performance; explicitly support or reject external engines |
| Clones | Native exact and near-clone checks | Complete parity and adversarial checks; AST Type-2/Type-3 clone work remains separate |
| UI | Static native checks, colors, experimental static wiring snapshots (`--before`/`--kept`) and plaintext localhost browser/CDP render audit | TLS-proxied CDP transport if ever needed, wider config/error parity and broader end-to-end tests |
| Prose | Feature-enabled experimental native CLI has rhythm, with Node-derived compression and CLI differential tests; default build still rejects rhythm | Validate the opt-in provider and CLI parity across the platform/Node matrix, expand adversarial tests and agree on a version/security-update contract before default enablement |
| Deep Type Graph | Not implemented in Rust | `tree-sitter`/resolver integration and `type-tangle`, `field-leak`, `shallow-module`/wrapper checks for planned languages, with accuracy tests |
| Unified harness and other modes | Native `--harness`, POSIX `--verify` and isolated-workspace `--mutate` are experimental; native receipt checks exist; Node-only modes are listed in `docs/NATIVE_MODE_MATRIX.md` | Validate platform and client behavior, extend mutation scope and implement missing ports only if chosen |
| Fix and write-time hooks | Native `--fix` now implements all 9 FIXABLE_RULES with byte-identical output vs Node on 19 differential cases including stdout (`tests/native-fix/differential.mjs` in CI); native pre-tool, stop guard and read-only stdin-path cover limited subsets | Cross-platform differential CI, payload dialects and circuit-breaker parity; safe encoding, exit semantics and security parity |
| MCP | Experimental native stdio server exposes all four tools; Node remains the default and its feature/config parity and real-client integration remain unverified | Native protocol/tool compatibility across supported versions and harness clients; lifecycle and error tests |
| Config and install behavior | Native handles a subset; known keys fail closed, unknown top-level keys warn on stderr and are ignored like Node, a core rule id at top level still fails | Complete configuration and installation/doctor parity or document and test deliberate differences |
| Golden oracle | 55/55 against the actual Rust executable | Keep CI green and broaden differential matrices beyond the oracle |
| Detection and false positives | Native detbench passes 181/181 shared positive cases; Node and native pass 24 hand-written labeled cases across six rules (12 positive, 12 negative) | Expand native recall, silence/false-positive and mutation gates, and security regression suite |
| Performance | Fresh-process synthetic 2,000-file benchmark exists; Node-supervised launcher p50/p95 31.392/37.990 ms in one small Linux run | Measure true cold starts and end-to-end harness latency on representative machines and workloads; meet `<10 ms` target under stated conditions |
| Platform binaries and fallback | Experimental POSIX launcher, trusted-digest manual install and manual attested workflow artifacts; no native release | Validate CI and provenance policy, sign/verify and publish supported platform artifacts; Node fallback when absent/unsupported, no network in hooks |
| Cross-platform and release | Rust tests/smokes configured in CI; no v4.0 release | Pass Linux/macOS/Windows CI, npm and skill installation, Action/PR-triage, upgrade/uninstall, docs and release checks before tagging |

### Node baseline reads and writes

Node `--baseline-write` and `--baseline-prune` preflight the existing baseline
before scanning. Input and output are limited to 4 MiB; invalid UTF-8, NUL,
symlinks, hardlinks and non-regular files are refused. A changed target is
rechecked before replacement, and creation uses an exclusive hard link. POSIX
mode bits are retained, but ACLs, xattrs and file identity may be lost. This
is not race-free or durable directory synchronization; an interrupted run or
cleanup failure may leave a temporary file, and a cleanup error after publishing
may report failure when the new file exists. Filesystems without hard links may
reject creation. Node baseline reads used by scan, staged/diff, post-tool,
harness and MCP also use the bounded snapshot and reject unsafe input; CLI
returns 2 or MCP returns a tool error. This is not an authenticated baseline.
Source reads and selection have since gained separate bounded checks, but
excluded, ignored or absent tracked files are not covered, so this does not
guarantee a complete baseline. Other input files and external processes are
not covered by these baseline limits. Windows/macOS and external CI are not verified.

### Node fix safety

Node `--fix` preflights selected sources before applying changes: paths must
stay inside the scan root; UTF-8 (including BOM), consistent LF/CRLF, regular
single-link files and no symlink path components are required. Inputs are
limited to 4 MiB per file, 10,000 selected files and 256 MiB total. The existing
selector, config loading and generated-file metadata are not bounded by these
post-selection limits. Dry run performs the same source preflight without
writes; apply also checks the baseline before any source write. Existing
mechanical rules and generated-file filtering remain Node-specific and do not
imply native parity. Writes preserve POSIX mode bits and recheck the snapshot,
but a later error can leave earlier files changed, races remain, and replacement
can lose ACLs, xattrs or file identity. A crash may leave a temporary file; the
directory is not fsynced. Windows/macOS and external CI remain unverified.

### Native harness, baseline and post-write check

`--harness` runs L1 plus integrity, architecture, drift and clones using the
existing native engines, in all four native report formats. `--staged` and
`--diff` are supported. The MCP harness uses the same layer implementation but
excludes L1, matching its advertised scope. The native engines and config parser
remain partial; this is not a complete implementation of UI/prose/verify modes.

`--baseline-write` and `--baseline-prune` edit `stop-ai-slop.baseline.txt` only
after a full-root scan respecting the current config; explicit partial paths and other modes are
rejected. The native writer checks for static symlinks and non-regular files,
rejects hard-linked targets on Unix, checks for a changed baseline, writes a
same-directory temporary file and renames it. It refuses to proceed when Git
fails for a detected repository. These checks are not race-free, do not lock the
workspace or synchronize the directory, and a replacement may lose ACLs or
extended metadata. Windows hard links are not checked. Back up important
baselines before using these experimental write modes.

`--fix --dry-run` previews conservative full-line comment removals and returns 0
even if findings remain; `--fix`
applies them and reports remaining findings. Only `multi-line-comment` and
`vend/file-summary-header` findings whose entire spans are standalone line
comments are eligible. Inline comments, block comments, security repairs and
other fixable rules are intentionally left untouched; generated files and
suppression directives are protected. Source must be UTF-8 with consistent line
endings and paths must remain inside the scan root with no symlink components.
All files are planned before writing and targets use the same optimistic
same-directory replacement as baseline writes. Concurrent changes, ACLs, extended
metadata and Windows hard links have the same limitations described above; a
later write failure can leave earlier files changed. Review a dry run and back
up important files before using this experimental mode.

`--detbench` runs the shared `detbench-corpus.json` through the native detector;
`STOP_AI_SLOP_DETBENCH` selects another corpus. Linux passes 181/181 entries,
all for `multi-line-comment`; missing, empty or malformed corpora return 2 and
misses return 1. Both engines reject corpora over 8 MiB, over 20,000 entries,
unknown L1 rule ids, unsupported file profiles, invalid UTF-8 or unpaired
surrogates (including in overwritten duplicate keys), a UTF-8 BOM, malformed
entries and empty arrays; names in
diagnostics are sanitized. A missing explicit override is an
error in both engines. A missing default corpus remains exit 0 in Node but exit
2 in native. Stable symlinked corpora remain accepted. Node uses nonblocking
open where available; both engines compare descriptor/path metadata before and
after reading. In Node a path disappearing after preflight is an error, not a
missing default. Native still has a check/open race that may block on a
substituted FIFO, and neither engine provides race-free filesystem access or an
atomic snapshot.
This is recall on a narrow positive corpus, not a false-positive or whole-engine
quality guarantee.

`--stdin-path` reads a post-write hook payload, scans the named file, returns 2
and emits findings on stderr for errors. Missing/unrecognized paths are ignored;
invalid JSON and unsupported native config return 2. It is not automatically
installed and does not implement `--fix-suggestions`.

### Experimental native receipt check

`--check-receipt [--receipt <path>] [--max-age <seconds>]` reads Node v1
receipts and checks their digest, result, optional age and current workspace tree.
It supports native text/JSON/SARIF/agent reporting and returns 0 for an accepted
receipt, 1 for invalid/stale/failed/expired receipts and 2 for unsupported inputs
or I/O errors. Both checkers require a v1 structure, valid UTC timestamp and
matching file count, and reject a future timestamp when checking age. Native
requires integer `--max-age`; Node accepts positive fractional values. Native
and Node both refuse included workspace files over 4 MiB. Native also rejects
non-UTF-8 paths and filesystem read errors. Both engines reject non-regular or
oversized receipt files and bound the read to 1 MiB plus one byte; their error
status may differ. Native checks metadata before and after reading, but open is
not race-free and may follow a replaced path or block on a substituted FIFO.
Node's custom
receipt inside the scanned tree still affects that tree unless excluded.

**A v1 receipt hash is unkeyed and forgeable.** It detects accidental changes,
not the identity of the issuer or proof a command ran. Excluded entries are not
covered. Node and native refuse included symlinks and special entries; their
checks and error statuses can differ. Neither checker provides a race-free workspace snapshot, and concurrent
filesystem changes or path replacement can change what is checked. Treat it as
an advisory mechanism, not an authorization or security boundary. Config and
filesystem compatibility remain limited; Linux process tests cover both
Node-produced and native-produced receipts and deliberate refusal cases.
A signed v2 protocol (`--verify --attest`, Node-only) is specified and tested
in `docs/RECEIPT_TRUST.md`; it still requires external key custody and a
policy owner before it can be treated as trusted evidence.

Node receipt checks use bounded reads of at most 1 MiB, require strict UTF-8
JSON and well-formed Unicode strings (including strings in overwritten duplicate
keys), and reject static symlink and special-file
receipt targets. On POSIX they use `O_NOFOLLOW` and `O_NONBLOCK` where
available. Metadata from the opened descriptor and path is compared before and
after reading as a best-effort change detector; this is not a snapshot lock or
race-free identity check, and parent components may still be links. Invalid
receipts are reported as findings rather than being accepted.

Node `--verify` validates its options before touching receipts, then writes an
invalid pending record to the default receipt and any chosen custom receipt.
A custom write target must now be a direct file in `.stop-ai-slop` (the
read-only checker can still inspect another explicit path). Static symlink and
hardlink targets and a symlinked `.stop-ai-slop` directory are refused; the
writer uses `O_NOFOLLOW`/`O_NONBLOCK` where available and verifies the opened
file before truncation. The command runs through the same asynchronous supervisor
as Node mutation: stdin is closed, up to 8 MiB per output stream is buffered,
and the default deadline is 120 seconds (`--verify-timeout-ms`: 1–1,200,000 ms).
After writing pending, Node preflights the workspace before launching the
command and hashes it again afterwards; an unreadable or oversized included file
fails the run without a final receipt. A normal nonzero exit records a failed
receipt and returns 1. Timeout, direct
signal, overflow, interruption or process errors return 2 without writing a final
receipt; absent command interference, pending remains. A successful or normally
failed command is followed by exact-byte checks that both pending records remain
unchanged, before and after hashing, before writing a final receipt. Invalid flags,
other modes, paths or non-text formats cannot be combined with `--verify`.

These checks are best-effort, not an atomic or authenticated transaction. A
command can change or forge receipt files, including writing a valid forged
receipt before interruption; changed pending data is not blindly overwritten.
Concurrent path replacement, parent-component symlinks, power loss and races
between checks and writes remain possible. POSIX cleanup attempts to kill the
shell's process group on failure and after normal exit. On Windows, failure cleanup
attempts `taskkill /T /F` while the shell is live, reports a failed or timed-out
cleanup, and falls back to killing the shell. GitHub run 47592051197 passed the
receipt process and descendant tests on Windows Node 18, 20 and 22.
Once the shell has exited its descendants cannot be reliably identified; normal
exit, escaped children, PID reuse and races remain outside the guarantee. Commands
are not sandboxed. Linux integration tests cover deadlines, output limits, normal
failure, signals, pending changes and custom targets on Node 18.20.8, 20.20.2 and
22.22.3; Windows, macOS and external CI have not been confirmed.

Explicit Node `--check-receipt` does not allow rule configuration to suppress
or downgrade receipt failures. Tree traversal read errors fail the check rather
than silently omitting files. Node strictly decodes directory-entry names as UTF-8
and rejects invalid byte names rather than confusing them with U+FFFD. Excluded
directories are not traversed. Node rejects included symlinks and special files,
including those added after a receipt; excluded entries are not checked. POSIX
entry-type and invalid-name cases are tested on Linux, not Windows or macOS.
Native entry-type tests also cover preflight and post-command behavior on Linux.
Node opens listed workspace files without following
the final symlink where supported, checks descriptor/path metadata before and
after, and bounds reads to 4 MiB plus one byte. Included files over 4 MiB are
refused rather than represented by size/mtime. This deliberately invalidates
checks of older v1 receipts while such files remain included. Excluding a file
removes it from the evidence; it does not verify the file. Workspace preflight
and the post-command hash each traverse and read the tree, adding I/O cost.
Both implementations stream directory entries and refuse trees deeper than 64
directories, more than 10,000 visited entries, or over 256 MiB of included file
content. Entries in visited directories count even if excluded; excluded
directories are not traversed. Boundary tests cover both engines on Linux;
Windows, macOS and external CI are not yet confirmed. Error statuses can differ.
These best-effort checks are not a consistent snapshot and do not secure
directory traversal. Existing Node receipts with malformed fields or invalid
timestamps are rejected even if their digest matches. Stop findings remain subject
to harness rule configuration, and
`--no-receipt-required` explicitly disables the receipt requirement. Do not rely
on this mechanism as proof of execution or as an authorization boundary.

The experimental POSIX `--verify --cmd '<command>'` runs `/bin/sh -c` from the
workspace root and writes a compatible v1 receipt. It does not sandbox the
command: only run trusted commands. After validating options and receipt targets,
it writes pending before tree preflight and command execution. A tree-preflight
failure therefore invalidates the old default receipt. A custom `--receipt` must
be a direct file under `.stop-ai-slop`; using one invalidates the old default too,
and both pending files are checked before and after the post-command tree hash.
Multi-target writes are not transactional: a partial write failure may leave one
old receipt unchanged. Earlier option or target validation can also fail before
invalidation. A failed command writes a v1
receipt with its nonzero exit and returns 1; setup, timeout, output-limit or I/O
errors return 2. The default timeout is 120 seconds; `--verify-timeout-ms` accepts
1–1,200,000 milliseconds. Each output stream is buffered up to 8 MiB and is
emitted after the command finishes; stdin is closed. On timeout the running shell's
process group is killed best-effort, not sandboxed: detached children can survive,
and if the shell has already exited while descendants retain its pipes they may
survive a timeout or output-limit error. Commands should wait for their own children. Parent directory
checks, pending-file checks, file metadata checks and same-directory replacement
are not race-free; ACLs/xattrs, directory durability and concurrent executions are
not guaranteed. Windows native `--verify` refuses execution; Node remains available.

### Experimental native mutation testing

`--mutation-plan [paths...] [--max-mutants N] [--format json]` is read-only and
shows a bounded list of line mutations for supported JS/TS/Python files. Mutation
operators are generated from the Node implementation and checked for drift; the
planner is not an AST-aware mutation engine. It respects `excludePaths` and skips
test files. It refuses unsupported encodings, mixed line endings, external paths
and symlinked selected paths. Default limit is 25; the explicit maximum is 1,000.

On POSIX, `--mutate --test-cmd '<trusted test command>' [paths...]` copies the
workspace to a private temporary directory, runs a baseline and each mutant in a
fresh copy, and reports survivors. It supports the native report formats and
`--strict`. A failed baseline, no candidates, filesystem errors, timeout or output
overflow or direct shell termination by signal returns 2; these are **not**
counted as killed mutants. Both Node and native also reject mutant command exit
126 or 127, which can indicate a shell invocation failure. On POSIX, they also
reject 128–255, which can encode a signal delivered to a child of the shell.
Intentional exits in these ranges are indistinguishable and are rejected too.
Other nonzero statuses are still counted as killed: a shell or test runner can
mask launch errors, signals, and infrastructure failures as ordinary test failures. A passing
baseline does not prove that a mutant was killed for the intended reason. The per-run
timeout defaults to 30 seconds (`--mutation-timeout-ms` allows 1–1,200,000 ms),
and output is bounded to 8 MiB per stream. Windows only supports planning; native
mutation execution fails closed.

Both `--mutation-plan` and `--mutate` support `--staged` and `--diff <commit>`
(or `--diff=<commit>`) to select added lines. A single commit reference is
resolved before diffing; ranges and additional paths are rejected. Selected
staged files must match the index byte-for-byte, and added lines must match the
working files. Unmerged indexes, Git errors, unsafe paths and unsupported encodings
fail closed. This selects mutation sites, **not a staged workspace snapshot**:
the baseline and mutant runs still copy the working tree, including unstaged
changes in other files. Binary/deletion-only changes have no line mutants; a
mutation run with no candidates returns 2. Git and filesystem checks are not
atomic with the subsequent copy.

Copies skip `.git`, `node_modules`, `.stop-ai-slop`, `.next`, `dist`, `build`,
`target` and `.venv`; tests relying on them must use another approach. Non-skipped
symlinks and special files are refused; limits are 4 MiB per file, 256 MiB total,
10,000 entries and 64 directory levels. Temporary cleanup is best effort and may
leave data after a crash or kill. The command is **not sandboxed**: it can still
access or modify absolute paths, the real workspace, external services and escaped
processes. Only run trusted tests, and do not rely on copying as a security
boundary. Filesystem checks are not race-free, dependencies are not installed, and
a finite set of textual operators cannot establish test adequacy. Node's mutation
runner and native runner intentionally differ in isolation and error handling.

Node mutation now prepares one bounded seed copy and runs the baseline and each
mutant in a separate fresh copy. Selected sources are bounded to 4 MiB, checked
for strict UTF-8 and consistent line endings, and compared by SHA-256 against
the seed before any tests run; CRLF is preserved in mutated files. An explicit
empty diff has no candidates, and `--max-mutants` is limited to 1–1,000. The
copy skips the same named artifact directories as native, **including
`node_modules`**; it no longer links the original dependencies. Projects relying
on skipped directories must arrange a trusted test command/environment that does
not modify the original workspace. Non-skipped symlinks and special files are
refused, with limits of 4 MiB/file, 256 MiB/tree, 10,000 entries and 64 levels.
A temporary parent inside the workspace is refused. Cleanup is best effort, and
may leave temporary data after interruption or failure.

Node mutation aborts with exit 2 rather than reporting a kill when the shell
fails to start, times out, exceeds its 4 MiB output buffer, is directly signaled,
or gives no exit status. No candidates also returns 2 rather than a 100% score.
Only an ordinary nonzero shell exit counts as a kill; a shell may translate a
child signal or command-not-found into such an exit, so this is not proof that a
meaningful test caught the mutant. Node uses one asynchronous process supervisor
with a 30-second default deadline; `--mutation-timeout-ms` accepts 1–1,200,000 ms.
It closes stdin, counts and discards each stream up to 4 MiB, and treats output
errors or overflow as inconclusive. On POSIX, timeout, overflow, SIGINT or SIGTERM
signals the live shell's process group with SIGKILL, best-effort. A signal received
by the runner aborts the operation and returns 2. After failure it destroys the
pipes and waits at most two additional seconds for shell exit before releasing its
process handle; the deadline covers inherited pipes even if the shell exits first.
After the shell exits, the supervisor now also signals its former group on timeout
or normal close (the group ID may have been reused). Windows attempts to kill
only the shell, not its process tree. Detached or regrouped children, forced
termination of the runner, signal failures and a stalled event loop can still leave processes running
or delay cleanup. Only trusted commands are supported; this is not a sandbox.
Node `--verify` uses the same supervisor with a separate output and deadline policy.

The copy is not a sandbox: a command with the user's privileges can access the
original workspace, seed, network and other paths, and detached children may
survive cleanup. Source paths and copy traversal use best-effort metadata checks;
they are not a race-free filesystem snapshot, and parents above the root can be
symlinks. Node and native still differ in command handling and other edge cases.
Node mutation uses a separate Git diff selector: `--staged` and `--diff <ref>`
are mutually exclusive and cannot be combined with paths. The latter resolves a
single commit (not a range); Git external diff and text conversion are disabled.
An unmerged index, invalid Git input, unsupported paths or a diff over 16 MiB
fail closed. Changed paths are collected as NUL-delimited names and literal
per-file pathspecs; added lines must still match the working file. For `--staged`,
each selected file must also match its index blob byte-for-byte. Configured
exclusions apply. This selects mutation sites, **not a staged workspace**: other
files in the snapshot still come from the working tree. Binary, deletion-only,
and changes without added eligible lines have no candidates. Git, path validation,
and snapshot creation are not atomic; external commands are not sandboxed.

Linux tests cover isolation, selected-source drift, Git diff/index checks, output
failures, SIGINT/SIGTERM, live process-group cleanup, inherited pipes and symlink refusal.
Windows process-tree cleanup, macOS and external CI have not been confirmed.

### Experimental native stop guard

With native opt-in and `--install-hooks --epistemic`, the launcher handles Claude
Stop as well as prompt events. Basic sycophancy and shell-tamper checks use
Node-derived patterns and a restricted config/payload grammar. Completion claims
with an accepted default v1 receipt are checked natively; missing, stale, failed,
unsupported or unreadable receipts delegate to Node before native output. Native
transcripts support regular UTF-8 JSONL files up to 8 MiB and the assistant text
and Bash/command event fields used by Node; missing, malformed, symlinked,
oversized or unreadable transcripts replay to Node, as do unsupported JSON/config
and invalid UTF-8. The 4 MiB limit,
unkeyed hash and snapshot limitations above also apply. Exit 1 is preserved for
findings; if Node is unavailable, fallback fails closed with 2. The handshake does
not authenticate the binary. Transcript support is intentionally restricted;
Linux corpus tests do not establish full parity or real-client compatibility. Default installation is unchanged.

### Experimental native MCP server

The Rust binary has an experimental stdio MCP server: run
`target/release/stop-ai-slop --mcp`. It implements initialization, negotiated
protocol versions, ping, tools/list, batches and all four tools (`slop_scan`,
`slop_explain`, `slop_baseline`, `slop_harness`). Scan and harness execute the
existing native engines in the same process. The catalogue is generated from
Node and checked for drift; the protocol probe exercises the shared dispatcher.

Native behavior has the scanner's existing config, traversal and layer limits;
unsupported config, invalid tool arguments, missing paths and errors surfaced by
the native engines are reported as tool errors. Some engine I/O paths still
skip unreadable files; full I/O behavior needs further hardening. Inputs must be UTF-8
JSON separated by LF, with a 4 MiB per-line limit (excluding LF); duplicate keys,
NUL, invalid Unicode and excessive nesting/value counts are rejected. Batches
are limited to 4096 items and 32 tool calls, and responses to 8 MiB. Invalid or
oversized input returns an error and the session continues; exceeding the line
limit is reported before a terminating LF arrives. These limits do not bound all
intermediate allocations or tool work. This is not complete protocol or Node
parity. Linux MCP TypeScript SDK 1.32.2 smoke tests passed for initialization,
listing, four concurrent tool calls and an error on both Node and native. Harness-client integration, adversarial filesystem behavior,
cancellation, cross-platform behavior and the full JSON/Unicode space are not
yet validated; cancellation is not implemented.
Tests cover interactive requests, batch state, all tools, native CLI comparisons,
foreign git roots, baseline/config handling, malformed/large input and slow
output pipes. Run `node tests/native-mcp/server.mjs target/debug/stop-ai-slop`.
For the optional real-client smoke, install `@modelcontextprotocol/sdk@1.32.2`
separately and pass its package directory to `tests/native-mcp/sdk-smoke.mjs`.
For both engines, run `SLOP_TEST_MCP_SDK=/path/to/node_modules/@modelcontextprotocol/sdk SLOP_TEST_NATIVE_BIN=/path/to/stop-ai-slop node tests/mcp/sdk-interop.mjs`.
Run `node tests/native-mcp/framing.mjs target/release/stop-ai-slop` for the
cross-engine framing checks. The SDK is optional, not a runtime dependency or a
CI prerequisite; the local SDK and native toolchain are not trusted CI evidence.

Node's `--mcp` remains the supported default and the installer is unchanged.
There is no automatic server fallback: an MCP session is stateful and replaying
it after responses have been sent is unsafe. Choose Node or Rust for the entire
session before starting it. The one-shot `--mcp-tool-native` experiment remains
available for explain/baseline differential tests; exit 75 is not a transport
fallback.

### Native write-hook work

The Rust CLI has an **experimental, opt-in** `--pre-tool-native` protocol and a
POSIX launcher. Node is always required for bounded supervision, even on the
native path. The launcher keeps stdin in memory (at most 4 MiB, 10 seconds),
runs the explicitly trusted native binary, captures up to 8 MiB per output
stream and validates its frame/status. Each native or fallback process has a
10-second deadline. Native timeout or output overflow fails closed with exit 2
without replay because state may already have changed. Missing or unstartable
binary or a clean framed exit 75 use Node fallback. A started child with a
crash, unexpected status, output or invalid frame fails closed without replay. Node
fallback failure also returns exit 2. Process-group termination is best effort,
not a sandbox. The protocol is not authentication. Default installations
still use Node directly.

To try it on POSIX (there is no native release):

```sh
cargo build -p slop-cli --release --locked
STOP_AI_SLOP_EXPERIMENTAL_NATIVE=1 node skill/scripts/scan.mjs --install-hooks
export STOP_AI_SLOP_NATIVE_BIN="$(pwd)/target/release/stop-ai-slop"
```

The binary variable must also be present in the harness process environment;
without it the launcher uses Node. Codex/Devin/Copilot pre-tool hooks installed
by this opt-in are affected. With `--install-hooks --epistemic`, Claude UserPromptSubmit and Stop also use
the launcher. Unsupported Stop cases replay to Node. Snippets and OpenCode
remain on their existing paths. Existing scanner-like hooks are not rewritten
when the opt-in changes: review and manually remove the intended entries before
installing the other mode. Do not delete unrelated hooks.
Windows uses the normal Node installer and is not supported by this launcher.
Only use a trusted binary: the protocol frame is not an integrity signature.
`--doctor` reports whether the binary configured in its own environment is an
executable file when native hooks are installed. It does not run the binary or
verify its protocol, trust, or the environment of a separate harness process;
its report is informational and does not alter hook configuration.

The native subset handles supported payloads, file decoding, generated files,
`.gitattributes`, breaker state and a deliberately narrow config grammar:
`scanGenerated`, `maxCommentLength`, `rules`, `harnessRules`, `generatedPaths`,
`excludePaths`, selected `overrides` and restricted ASCII `ticketPattern`.
Multi-file patches run natively only when the breaker is disabled. Other config
syntax, malformed/unsupported JSON and unsupported state request Node fallback.
Node remains authoritative for those cases.
State-file I/O remains non-transactional and is not race-free. A write failure
or crash now blocks without replay because state may already have changed.
When execution is cleanly delegated before writes, Node retains its existing
malformed-input and I/O behavior.

Linux tests compared 286 real native/Node payload results, 128 configuration
and 20 multi-file patch results, explicit fallback cases, multi-event breaker
behavior, and launcher installation/replay/migration.
This finite corpus is not full parity or validation with real harness clients;
macOS CI is configured but has not yet been confirmed. Complete config/protocol
parity, state concurrency, release artifacts, cross-platform and security
coverage are required before making native hooks the default. Experimental staging,
manual attested workflow artifacts and trusted-digest installation are documented
in `docs/NATIVE_PACKAGING.md`; the local tool does not authenticate binaries and
the workflow has not been validated in live CI.

### Native performance measurement

Run the benchmark to generate a JSON report:

```sh
node skill/scripts/rust/bench-native.mjs --binary target/release/stop-ai-slop --files 2000 --rounds 5 --warmup 1
```

It creates a synthetic project of small clean JavaScript files, measures fresh
processes for version, a single supported pre-tool payload and a full L1 scan,
and compares Node and native stdout/exit status where both are available. On
POSIX it also
measures native pre-tool and the launcher and fails if its observed Node fallback
was invoked. Native pre-tool and launcher measurements are skipped on Windows.
The script starts each sample as a new process, but does not flush OS caches and
runs cases in a fixed order; it is not a cold-machine or real-agent benchmark.
The percentile uses nearest rank and very small sample counts are not robust.

Before SEC-03v, one Linux x64 sandbox run on an Intel Xeon 2.60 GHz, Node 22.22.3, with 2,000
files, two warmups and 20 samples produced p50/p95 values of 8.945/10.907 ms for
the one-process launcher. The previous two-process launcher measured
11.164/11.798 ms in a preceding run on the same machine and binary. This small,
sequential synthetic sample is not a controlled performance guarantee: the new
median was under 10 ms but its p95 was not. Those results do not measure the current Node-supervised launcher. Different payloads, caches, hardware,
OS, scanner features and actual harnesses may differ.

### Native UI wiring snapshots

The experimental native `--ui --before path.json` captures the same static
links, fields, headings, buttons and handler counts as the JS snapshot; `--ui
--kept path.json` compares a new capture and reports `ui/wiring-lost` alongside
normal UI findings. Moving links, fields, headings or buttons between files is
allowed; handler counts are compared per file. This is regex-based static
analysis, not a browser or proof that interactions work. Snapshot capture has
no generated-file or diff filtering, like the JS snapshot.

Native restricts snapshot paths and input scopes to the project root and rejects
symlinks in visited UI paths and snapshot parents, and non-UTF-8 paths.
`--before` creates a new file only; it will not overwrite a snapshot. The snapshot must be version 1 with
well-formed entries; input files are limited to 8 MiB each, 32 MiB total and
20,000 files, and snapshot JSON to 8 MiB. Snapshot modes do not support staged or
diff scope; unsupported cases return 2. Binary files are skipped. Filesystem
checks are not race-free, and the snapshot can be forged or become stale; keep
it and the working tree trusted. Dynamic values and complete JS parity are not
implemented in snapshots. Process tests compare captured snapshots and four
output formats against Node on Linux; cross-platform CI is configured but not
verified.

### Native CDP render audit

The experimental native `--ui --render URL` path implements the same bounded
plaintext CDP surface in `crates/slop-ui/src/render.rs`: HTTP `/json/version`
discovery, WebSocket upgrade/framing/masking, browser-level endpoint taxonomy,
throwaway `Target.createTarget` isolation, frame/loader `load` matching,
device-metric overrides at 375 and 1280 px, probe snapshot validation and the
Node-equivalent render finding evaluator. `--cdp` accepts a plaintext HTTP endpoint or
browser-level `ws` URL; page-level targets, TLS-proxied `https`/`wss` transport,
credentials, oversized messages and malformed snapshots fail closed. This is
still not an SSRF filter, browser sandbox, network sandbox or complete WCAG
analysis; post-load DOM mutations, shadow DOM, frames, gradients and dynamic
style effects remain outside the probe.

`tests/native-ui-render/test.mjs` compares native and Node output against a real
localhost browser, including overflow, small targets, computed contrast, widow
headings, slow streaming load, endpoint forms and target cleanup. It passed on
Windows with Chrome 158.0.8127.107 and Edge 158.0.4370.61 headless. CI runs the
smoke only when a Chrome-family binary is installed; macOS, Linux distribution
variation, Firefox/WebKit and wider real-page coverage remain unverified.

### Native prompt guard (cut in 56d7e8c — historical record)

The opt-in launcher invokes a framed prompt-guard protocol in one native
process; unsupported JSON can delegate to Node, while incompatible older
binaries fail closed. The
confirmation regex and emitted context are generated from the existing JS
source and checked for drift. On Linux, 163 process-level comparisons cover
English/Russian framing, case, whitespace, JSON fields, Unicode and negatives;
launcher tests cover copied skills, missing/old binaries, replay, installation,
foreign hooks and migration. These cases do not prove full regex or client
parity. The default installation remains Node-based. Windows has no native launcher yet; cross-platform CI is configured but
not confirmed here.

### Experimental rhythm compression

The default CLI still rejects `--rhythm` and `proseRhythm: true`. An
experimental CLI build with `cargo build -p slop-cli --features node-deflate`
enables both options and fails closed if compression fails. The optional
`slop-prose` feature `node-deflate` builds a pinned subset of Node 22.22.3's
Chromium-modified zlib with project-prefixed symbols. It is not linked by the
default build. Sources, licenses, provenance and hashes
are under `crates/slop-prose/vendor/node-zlib/`; the offline integrity check
and tamper tests guard the pin. Vendored source is excluded from this project's
style scan, not from its integrity check or future security review.

On Linux x64, the provider matched raw-DEFLATE lengths for all 369 deterministic
inputs against Node 18.20.8, 20.19.6, 22.14.0, 22.22.3 and 24.13.0. Inputs
include the 50 prose fixtures, binary data, chunk boundaries and prose examples
on both sides of the 0.36 cutoff. Rhythm findings also match the recorded Node
fixtures with this provider. On Linux, 86 feature-enabled CLI differential
checks cover fixtures, 64 generated stress files, configuration, reporting,
stdin, diff and staged modes against Node 18.20.8, 20.19.6 and 22.22.3.
GitHub run 47596195201 passed all nine Linux, macOS and Windows
`node-deflate-experiment` jobs against Node 18/20/22, including staged rhythm
and the extended 379-input, 4 MiB compression corpus. This finite corpus is not
proof of parity for
other versions, architectures or inputs. `docs/NATIVE_RHYTHM_POLICY.md` sets a
conservative update and advisory-review policy, but no actual security review or
advisory-monitoring infrastructure is claimed.

The Chromium modification matters: on Linux, zlib-rs 0.6.9 had 109 different
lengths in 200 exploratory inputs, and stock zlib 1.3.1 via flate2 had 158 in
300; these samples differ and are not a comparative benchmark. Do not substitute
an approximate compressor or assume matching stock zlib versions are equivalent.
Before enabling native rhythm by default, establish a version contract, validate the CI
matrix and extend end-to-end, Unicode, threshold and failure-path tests.

Ordering: finish drift and parity first, then hook/MCP and harness-kit integration,
then deep graph, packaging/performance and end-to-end release gates. Some work
can proceed in parallel. Estimates require scoping the harness matrix and
benchmarking; no delivery date is committed.

### Node config read hardening (SEC-03d)

Config reads use a 4 MiB optimistic stable snapshot with strict UTF-8 and reject NUL, symlinks, hardlinks and special files. Missing config remains optional. CLI and supported hooks fail closed on config read/validation errors; MCP returns tool errors and stays alive. `evaluateEdit` reloads config for each call. This is not a race-free filesystem transaction, the existing YAML subset is not a complete strict YAML validator, and source selection/read and cache safety remain separate open work. Linux Node 18/20/22 were tested locally; Windows/macOS and external CI were not.

### Root generated metadata and Git process limits (SEC-03e)

Node uses a bounded stable 4 MiB UTF-8 snapshot for root `.gitattributes`, rejects NUL and unsafe file types, and limits generated patterns and matching work. Main rev-parse, ls-files and diff calls have a 10-second child timeout and output limits; diff disables external diff, textconv and fsmonitor. Root attributes are checked before Git diff, preventing a static FIFO there from hanging the call. These checks are optimistic, not race-free. SEC-03ap subsequently added a static index/base-tree preflight for nested and Git info attributes before the main diff and mutation selector; other Git invocations, system/nonstandard global attributes and descendants remain outside that protection, and timeouts are not a sandbox. Only Linux Node 18/20/22 were checked locally; Windows/macOS and external CI remain open.

### Node source reads (SEC-03f)

`readDisk` and `readScannable` use optimistic stable regular single-link snapshots limited to 4 MiB per source. Errors are no longer silently treated as an empty scan; CLI exits 2 and MCP returns a tool error. Ordinary full scan and MCP scan also limit their selected inputs to 10,000 files and 256 MiB. Missing tracked working-tree paths remain excluded; absent edit/diff inputs can still be intentional. UTF-16 BOM decoding, replacement of invalid UTF-8 and binary NUL skipping are preserved. Other traversals do not have all these aggregate guarantees; collection itself is not a bounded snapshot, outside-root scan paths are still allowed, and filesystem races remain. Tested locally on Linux Node 18/20/22, not Windows/macOS or external CI.

### Node scan cache (SEC-03g)

Node no longer reads or writes persistent scan caches. `--cache` uses a bounded process-local LRU, rereads each source snapshot, compares exact decoded text, and includes scan policy, profile and generated status. Hits return copies, and the ordinary scan count and byte limits still apply. A one-shot CLI invocation has no cross-run cache speedup; the old `STOP_AI_SLOP_CACHE` and `STOP_AI_SLOP_CACHE_PATH` variables no longer control scanning. Existing cache files are left untouched. This is not authentication or a filesystem sandbox. Linux Node 18/20/22 tested locally; Windows/macOS and external CI remain open.

### Node traversal limits (SEC-03h)

Source fallback, UI and prose directory walks are iterative and limited to 100,000 visited entries, depth 64, and 10,000 selected paths/files; errors no longer silently skip unreadable directories. Git listing is capped at 32 MiB and 100,000 UTF-8 names (each at most 4,096 characters), rejecting unsafe paths; only selected names count toward the 10,000 file limit. Existing deleted tracked paths are still omitted. Selection and directory checks are optimistic, not race-free; ignored directories and other repository traversals remain outside these guarantees. Linux Node 18/20/22 were tested locally, not Windows/macOS or external CI.

### Node stdin and MCP framing (SEC-03i)

Pre-tool, stdin-path, prompt guard, stop check and stdin prose accept up to 4 MiB of strict UTF-8 without NUL and wait at most 10 seconds for stdin; size, decoding and read failures exit 2. Malformed hook JSON is rejected as described in SEC-03k; unsupported or targetless events can still be ignored. MCP accepts NDJSON lines up to 4 MiB, batches up to 4096 messages and 32 tool calls, caps responses at 8 MiB, honors output backpressure, and recovers after an oversized or malformed line. Its lifetime is not subject to an idle timeout, and the response limit does not bound all computation or intermediate results. Initially Node-only; native MCP framing now has corresponding limits and cross-engine Linux tests (MCP-01d). Full parity, Windows/macOS and external CI remain open.

### Auxiliary inputs, trend and child processes (SEC-03j)

Node `--input` files, `--layers` files and Stop transcript paths use 4 MiB strict UTF-8 snapshots and reject NUL, symlinks, hardlinks, special files and changed snapshots. A supplied missing transcript or read failure exits 2; malformed transcript lines are rejected under SEC-03k, but the payload is not validated against a complete schema. Trend reads are bounded and writes use a checked temporary replacement or exclusive creation, preserving POSIX mode where supported. They are not race-free or multi-file transactional: parent directory creation can remain after failure, ACLs/xattrs and identity may change, directory fsync is absent, and cleanup errors may leave temporary files.

Node doctor Git probes, install hook-path resolution, mutation Git, trend Git, churn and deslop probes use 10-second child deadlines, with bounded output where captured; bench Git uses 120 seconds. Hook-path lookup errors stop installation before writing. Non-timeout failures in some optional diagnostics still have fallback behavior. Timeouts are not sandboxing or process-tree cleanup, other Git/process paths and nested attributes remain open. Linux Node 18/20/22 tested locally; native parity of new limits, Windows/macOS and external CI remain unverified.

### Node hook JSON ambiguity (SEC-03k)

Node pre-tool and stdin-path reject malformed, non-object, duplicate-key, invalid Unicode/NUL and excessively nested or large JSON with exit 2. Prompt/Stop object-shaped JSON and every nonblank transcript line use the same checks; MCP emits a parse error and remains alive. Plain-text prompt/Stop inputs remain supported; unknown or targetless events can still be ignored and this is not a complete schema. Native MCP now uses strict JSON checks, with cross-engine framing fixtures (MCP-01d); other optional native fast paths require separate verification. Do not infer native parity or real-client integration from the Node tests. Tested locally on Linux Node 18/20/22; Windows/macOS and external CI remain open.

### UI, audit and breaker file surfaces (SEC-03l)

Node UI snapshot reads and design-token candidates, audit logs and breaker state use 4 MiB strict UTF-8 optimistic snapshots. NUL, symlink components, hardlinks, special files and detected changes fail; UI snapshots require version 1 and typed entries, and UI capture limits source scope to 10,000 files and 256 MiB. Invalid JSON design-token content is still ignored, but an unsafe or unreadable token file now fails the UI command. Writes use checked temporary replacement or exclusive publication; existing POSIX mode is retained and new audit/breaker files default to 0600. Audit output sanitizes terminal controls. Oversized, incomplete or malformed audit records make `--audit` fail; appends and loop state remain best effort, so concurrent updates or warnings can be lost, without changing the underlying gate verdict.

This is not locking or a race-free transaction: parent/rename races, partial directory creation, cleanup residue, loss of identity/ACLs/xattrs and no directory fsync remain. File replacement can conflict with external log writers; existing malformed logs/state require manual repair. Optional native paths do not yet implement all these contracts. Linux Node 18/20/22 tested locally; Windows/macOS, real clients and external CI remain unverified.

### Process cleanup and PR triage (SEC-03m)

The Node verify/mutation command supervisor now attempts POSIX group SIGKILL on timeout, output overflow or interruption even after its shell exits, when descendants retain its pipes. This remains best effort, not a sandbox or complete process-tree cleanup: detached/re-grouped descendants, process-group identifier reuse, races and Windows remain outside the guarantee. Since QUAL-02g, normal close also triggers a best-effort group kill even when descendants closed their pipes. Prior synchronous Git/doctor probes still only target their direct child.

`pr-triage.mjs` reads a required 4 MiB strict UTF-8 event snapshot, rejecting NUL, symlinks, hardlinks, special files and detected changes; it gives each direct scanner child 120 seconds, SIGKILL and 64 MiB per captured stream. A failed child produces exit 2, while subsequent checks still run. The deadline does not clean up the scanner's descendants and up to four deadlines can accumulate. Linux Node 18/20/22 tested locally; Windows/macOS and external CI are unverified.

### Integrity supply-chain traversal (SEC-03n)

Node integrity supply-chain selection now uses the bounded iterative walker: at most 100,000 directory entries, depth 64 and 10,000 selected files/paths. Existing special hidden agent directories remain eligible; other hidden and skipped directories remain excluded. Explicit missing/unsafe paths and traversal failures no longer silently produce an incomplete clean result. Combined integrity source inputs are capped at 10,000 files and 256 MiB. CLI errors exit 2 and MCP reports a tool error. These are optimistic checks, not a race-free filesystem snapshot; excluded/skipped directories are not scanned and native parity is not claimed. Linux Node 18/20/22 tested locally; Windows/macOS and external CI remain unverified.

### Architecture and drift metadata (SEC-03o)

Node architecture/drift metadata (`tsconfig.json`, `jsconfig.json`, `go.mod`, `package.json`, `Cargo.toml`, `pyproject.toml` and `requirements.txt`) uses optimistic 4 MiB strict UTF-8 snapshots, rejecting NUL, symlink components, hardlinks, special files and detected changes. Missing metadata remains optional; malformed JSON still falls back to an empty interpretation rather than failing. Nearest-package lookup stays inside the project root, and drift source inputs have a 10,000 file/256 MiB budget. Unsafe reads fail CLI with 2 and MCP with a tool error. Parsing remains heuristic, reads may race, other documentation traversal remains open, and no native parity is claimed. Linux Node 18/20/22 tested locally; Windows/macOS and external CI remain unverified.

### Diagnostic inputs and history (SEC-03p)

Node drift scans the root and `docs` directories with streaming iteration and a 100,000-entry limit per directory, caps selected documentation and referenced reads at 10,000 files and 256 MiB, and surfaces directory errors. Candidate document and directory symlink components fail; unselected entries, dangling links skipped by existing link checks, concurrent races and other traversals are not covered. CLI returns 2 and MCP returns a tool error on detected failures.

`--diff-test --cases` now reads a 4 MiB strict UTF-8 optimistic snapshot before importing either module, rejects ambiguous JSON, depth over 64, more than 100,000 values/keys and more than 10,000 cases. Empty arrays remain accepted. Imported modules and functions are trusted arbitrary code in the main process, without sandboxing, isolation or timeout. Bench history is read and validated before network/cache activity, and writes use optimistic checked replacement or exclusive publication; invalid history now fails instead of silently resetting. Audit mining for the detbench generator reads a bounded snapshot and rejects malformed or incomplete records instead of skipping them. The generator's corpus writes were subsequently hardened in SEC-03r; benchmark checkout was subsequently changed in SEC-03s, but Git execution remains unsandboxed. Optimistic writes retain parent/rename races, partial directory creation, possible temporary residue and loss of ACLs/xattrs; no native parity is claimed. Linux Node 18/20/22 tested locally; Windows/macOS and external CI remain unverified.

### Native hook JSON guard (SEC-03q)

The native pre-tool, prompt and Stop hooks now delegate malformed or ambiguous JSON to Node (exit 75): duplicate decoded keys, invalid Unicode/NUL, depth over 64, more than 100,000 values or keys, and non-object JSON where an object is required. Native stdin-path rejects invalid objects with exit 2; nonblank native transcript lines undergo the same object validation and the static transcript size limit is 4 MiB. Native one-shot stdin reads at most 4 MiB plus one byte and rejects invalid UTF-8/NUL. Normal plain-text prompt/Stop inputs remain supported.

This does not establish full Node/native parity or complete schema validation. Direct native hooks have no stdin deadline. SEC-03t/u/v subsequently bounded the launcher's input and selected native hook file reads; filesystem races and other native paths remain separate risks. Native MCP is not covered by this change. Linux Rust 1.88 tested locally, using offline dependency sources not independently compared against crates.io archives. Windows/macOS, real clients and external CI remain unverified.

### Detbench generator corpus writes (SEC-03r)

The Node detbench generator reads its committed corpus as a 4 MiB strict UTF-8 optimistic snapshot, validates array entries, known rules/profiles and unambiguous JSON, and uses checked temporary replacement or exclusive creation for `--write` and `--normalize`. Existing malformed, oversized, linked, special or changed targets fail instead of being overwritten; `--write` may create a missing corpus. `--check` compares the same snapshot rather than rereading the file. Existing malformed corpora must be repaired manually. This is not locking or a race-free transaction: parent/rename races, partial directory creation, cleanup residue, loss of file identity/ACLs/xattrs and no directory fsync remain. The generated corpus is not guaranteed to be useful or nonempty. Linux Node 18/20/22 tested locally; Windows/macOS and external CI remain unverified.

### Benchmark working directories (SEC-03s)

Node `--bench` and `--bench-write` now fetch each pinned GitHub commit afresh into a private uniquely created temporary directory, verify its HEAD, and remove it after scanning. They never reuse, mutate or remove prior benchmark caches; `STOP_AI_SLOP_BENCH_CACHE` is ignored, so each run requires network and Git. Git init/fetch/checkout disables templates, hooks, global/system config, fsmonitor, interactive prompts, file transport and inherited `GIT_*` variables; scan selection uses an isolated Git environment too. Directory identity is checked before operations and cleanup, and a detected replacement refuses cleanup rather than deleting the replacement.

This is not a sandbox, a process-tree cleanup mechanism or a race-free filesystem transaction. The executable and temporary root are still supplied by the environment; races, interrupted runs, cleanup refusal, disk/network consumption, global configuration in other Git calls and descendants of timed-out Git remain risks. Old caches are not automatically deleted. Linux Node 18/20/22 tested with offline local Git fixtures and injected failures; Windows/macOS, real full-cohort networking and external CI remain unverified.

### Native breaker file state (SEC-03t)

Experimental native pre-tool now takes a 4 MiB regular single-link optimistic snapshot, refuses symlink components and uses nonblocking/no-follow opens on Linux x86_64/aarch64 and macOS. It validates state JSON and publishes changes through exclusive temporary files and version/content rechecks; unsafe and unsupported reads delegate to Node before a verdict. Since SEC-03aa, write failures block without replay. New files use owner-only permissions and existing POSIX mode is retained. Missing parent directories or unsupported platforms may require Node fallback.

This is not locking, a race-free snapshot or a filesystem transaction. Parent and rename races, missed concurrent updates, partial effects, possible temp residue, lost ACLs/xattrs/identity and absent directory fsync remain. Config, source, attributes, transcript and launcher surfaces are not covered by this item. Linux x86_64 Rust 1.88 tested locally; macOS, Windows, real clients and external CI are unverified.

### Native hook file reads (SEC-03u)

Experimental pre-tool reads configuration, root `.gitattributes` and patch source, and stop reads transcript through bounded 4 MiB optimistic regular single-link snapshots. Symlink components, special files, detected changes, invalid config/attributes encoding and excessive generated patterns delegate before a native decision. Config is parsed from the same captured bytes. Attribute matching has a conservative work preflight. Missing patch source remains allowed.

This is not a race-free filesystem snapshot. Other native CLI/MCP reads, Git and nested attributes, and external client behavior are not covered. Unsupported platforms delegate. Linux x86_64 tested locally; macOS, Windows and external CI are unverified.

### Launcher supervision (SEC-03v)

The POSIX launcher now always requires Node, including supported native events. It buffers at most 4 MiB of raw stdin for at most 10 seconds, without temporary payload files. The native child and Node fallback each have a 10-second deadline and an 8 MiB limit per output stream. Timeout/overflow kills the process group on a best-effort basis and returns 2 without replay; this avoids knowingly repeating partially completed native side effects. SEC-03aa subsequently changed replay: invalid protocol or unexpected exit fails closed; only missing/unstarted binaries and clean framed delegation replay. The limits can reject formerly accepted slow or large responses, and exit-2 handling varies across harnesses. Node is required even if the native binary is present. A Linux x64, Node 22.22.3 synthetic run with 2,000 files, one warmup and five samples gave launcher p50/p95 31.392/37.990 ms versus direct native 3.373/3.829 ms; the launcher benchmark includes a Node preload observer. This is a small sequential warm-cache sample, not a real-harness or controlled comparison with historical figures.

This is not a sandbox or a guarantee that escaped descendants are killed; forced termination may leave partial filesystem changes. The binary and Node environment remain trusted. Direct native entry points do not gain a stdin deadline. Linux x86_64 tested locally; macOS, Windows, real clients and external CI remain unverified.

### Native write snapshots (SEC-03w)

On Unix, experimental native baseline write/prune, fix and verify now use the shared optimistic 4 MiB single-link regular-file snapshot and same-directory writer. Supported Linux x86_64/aarch64 and macOS use no-follow, nonblocking reads; unsafe or detected-changed targets fail before publication. Before publication the temporary file's path, descriptor metadata and bytes are rechecked, and missing targets are created exclusively. Existing modes are preserved; new files use owner-only mode subject to umask.

These checks are not a lock or a filesystem transaction: parent and rename races remain after rechecks, metadata/ACLs/xattrs and file identity can change, interrupted publication can leave temporary files, and multi-file fix/verify operations can be partial. POSIX implementations outside supported safe-open targets fail closed for existing files. Windows keeps the prior native write implementation and does not receive these protections. Linux x86_64 tested locally; macOS, Windows and external CI remain unverified.

### Native CLI/MCP metadata (SEC-03x)

On Unix, native configuration, baseline (including `slop_baseline`) and root `.gitattributes` use optimistic 4 MiB regular single-link snapshots with no-follow/nonblocking reads on supported Linux and macOS. Missing files remain optional; unsafe or changed files, invalid UTF-8 and NUL fail rather than silently granting an exemption. Root generated attributes are limited to 1,024 patterns of at most 512 UTF-16 units. Matching uses a conservative 4 MiB work budget per path; if exceeded, attribute-based exemptions are not granted, which can produce more findings than Node's explicit error. Other generated-file rules still apply.

Checks are not atomic and parent/path races remain. Other native metadata, nested attributes, Git subprocesses and broader source traversal are not covered. On Windows the existing native filesystem read implementation remains; UTF-8/NUL and generated-pattern limits still apply but snapshot guarantees do not. Linux x86_64 tested locally; macOS, Windows and external CI remain unverified.

### Native scan scope and selected Git calls (SEC-03y)

Native L1 CLI/MCP scans and post-tool `--stdin-path` use optimistic single-link source snapshots of at most 4 MiB each on supported Unix platforms; detected symlinks, special files and changes fail. L1 scan totals at most 256 MiB of source bytes. Native fix also caps planned source inputs at 256 MiB. The shared source collector limits selections to 10,000 files, traversed entries to 100,000 and directory depth to 64. Git file listings are validated for complete UTF-8, safe relative paths, 100,000 entries, 4,096 UTF-16 units per path and 32 MiB. Excluded L1 files are skipped before source reads.

On Linux x86_64/aarch64 and macOS, selected `rev-parse` and `ls-files` calls use nonblocking, size-limited stdout, a 10-second deadline and best-effort POSIX process-group termination. Other Git invocations and native layers have separate behavior. On other platforms the Git output limit is checked only after capture, with no deadline; Windows source reads retain the earlier implementation, although selection/total checks still apply. These checks are not race-free, do not sandbox Git, cannot guarantee termination of escaped descendants, and do not bound all finding/output memory. Standalone native Git runs in its own process group on supported POSIX systems; if the native parent is forcibly killed before it can supervise Git, that group can survive. Under the launcher, SEC-03aa keeps selected Git calls in the launcher's native process group. Concurrent filesystem changes and partial effects remain possible. Linux x86_64 tested locally; macOS, Windows, real clients and external CI are unverified.

### Native receipt and corpus reads (SEC-03z)

On supported Unix platforms native receipt checking, workspace hashing and mutation reads use optimistic bounded snapshots with no-follow/nonblocking opens, component and descriptor checks. Read-only receipt/workspace files may have multiple hard links, preserving existing behavior; identity and link count are checked but hard links remain a shared mutation surface. Native detbench reads a regular single-link corpus of at most 8 MiB and rejects symlink components, unlike earlier native releases. Static symlink, FIFO and detected changes fail; stop delegates when it cannot validate a receipt.

Checks are not atomic: directory replacement and post-check races remain; receipts are unkeyed and forgeable. Existing Windows reads are unchanged, other unsupported Unix platforms may fail closed, and macOS/Windows/external CI have not been tested. Linux x86_64 used Rust 1.88 and offline GitHub-tag dependency sources not independently verified against crate archives.

### Receipt JSON ambiguity (SEC-01r)

Node and native receipt validation now reject duplicate keys (including escaped equivalents and nested keys), NUL strings, invalid Unicode, excessive depth (64) and more than 100,000 values/keys. Native receipt integer fields also enforce JavaScript safe-integer bounds. Previously accepted ambiguous or NUL-bearing receipts must be regenerated. Stop treats them as invalid or delegates; this is a parsing hardening measure, not authentication. The unkeyed SHA-256 digest remains forgeable and filesystem snapshots are not atomic. Some native numeric-format differences from Node remain. Linux Node 18/20/22 and Rust 1.88 tested locally; other platforms, real clients and external CI remain unverified.

### Native replay and process lifecycle (SEC-03aa)

The POSIX launcher now replays only when no native process started, or when it returns exit 75 with exactly the correct frame and no other output. Crashes, unexpected statuses, invalid frames, timeouts and output overflows return exit 2 without replay because native side effects may already exist. Native breaker read/validation errors can still delegate before a write; an error from a write attempt now blocks, even when no modification actually happened. Older or incompatible binaries may therefore block instead of automatically falling back: unset `STOP_AI_SLOP_NATIVE_BIN` or migrate to a compatible binary after review.

The launcher marks its native child with `STOP_AI_SLOP_NATIVE_LAUNCHER_GROUP=1`; selected native Git calls then stay in the child's process group. The supervisor tries to kill remaining group members even after a successful native exit and on interruption. Direct native execution normally retains its separate Git process group. This is best effort, not a sandbox: descendants can escape groups, SIGKILL of the supervisor cannot run cleanup, and a trusted but faulty binary can falsely return a clean 75 after side effects. The internal environment marker is not an authentication or security boundary. Exit-2 semantics depend on each harness. Linux Node 18/20/22 and Rust 1.88 tested locally; macOS, Windows, real clients and external CI remain unverified.

### MCP tool scope validation (MCP-01a)

Node's MCP tool handler rejects non-object arguments, non-string scan paths and
unknown or incorrectly typed harness layers and formats with a tool error. A
misspelled layer no longer produces an empty successful report. At that stage,
missing or null optional fields retained their defaults; MCP-01f below later
changed the null behavior. Native MCP already rejected unknown layers and
formats but full protocol/tool parity, real MCP clients and OS coverage were
not established by this change.

### Trend history validation (SEC-03ab)

Node trend reads and appends only version-1 JSONL entries with expected string
fields and finite, nonnegative numeric metrics; count fields must be safe
integers. Duplicate keys, invalid Unicode, invalid rows, unknown versions, more
than 10,000 entries or a line over 64 KiB fail with exit 2. Empty lines remain
allowed, and an unterminated final record is separated before append. Invalid
existing histories are left untouched and require manual review or migration;
unknown additional JSON fields are retained. Text output sanitizes and truncates
SHA identifiers; JSON output retains original data and consumers must handle it
as untrusted. The existing 4 MiB optimistic filesystem snapshot is not atomic
and cannot authenticate or prevent forged measurements. Linux Node 18/20/22
are tested locally; Windows, macOS and external CI remain unconfirmed.

### Installer JSON fidelity (SEC-02a)

Node installer and doctor now use the bounded unambiguous JSON parser for
package.json and managed hook objects: duplicate keys, invalid Unicode or NUL,
non-finite numbers, unsafe integers, depth over 64 and over 100,000 values or
keys are rejected. An unsupported package stops installation without changing
it or the pre-commit hook; an unsupported hook object is skipped, while other
hook plans may still be installed. Doctor marks those inputs invalid. This is a
compatibility change requiring manual review of affected configs. It is not a
lossless JSON editor: valid JSON is still reserialized and fractional numeric
precision and formatting can change. Copilot's existing foreign-file protection
and optimistic snapshots remain; multi-file installation and parent directory
checks are not transactional or race-free. Linux Node 18/20/22 tested locally;
Windows, macOS, real harnesses and external CI remain unverified.

### Installer Git regression fixtures (SEC-02b)

Installer security tests now use initialized, isolated Git repositories instead
of a bare `.git/hooks` directory, so they reach the intended package and hook
race/failure paths under strict hooks lookup. A process test exercises default,
relative and absolute `core.hooksPath`, linked worktree common hooks, repeated
installation, malformed `.git`, and POSIX symlink refusal. On Linux it also
runs actual Git commits: a staged multi-line comment is blocked and a clean
commit succeeds. Linked worktrees share the common hooks directory; absolute
hooksPath may point outside the project and must be trusted. Git settings and
hook scripts are not sandboxed. Tests do not establish transactional rollback,
resistance to concurrent changes, live agent integration, Windows hook execution
or macOS behavior. Linux Node 18/20/22 tested; external CI remains unconfirmed.

### Node diff-test semantics (NATIVE-01a) (cut in 56d7e8c — historical record)

Each synchronous function now receives separately cloned case arguments; a
mutation detectable after return or a thenable result fails with exit 2 rather
than silently comparing shared state or promises. Exceptions compare both type
and message; cyclic, undefined and bigint result descriptions no longer depend
on JSON serialization. This changes the contract: async and mutating functions
must be tested elsewhere. Mutation reverted before return, globals, time,
modules and filesystem side effects are not detected. Loaded JavaScript is still
trusted, executes in the main process, and can hang or terminate it; there is no
sandbox or synchronous timeout. Finite cases are not proof of equivalence. Node
18/20/22 tested on Linux; no native diff-test, macOS/Windows or external CI run.

### Mutation workspace directory bounds (QUAL-02f)

Node mutation's seed and per-run workspace copies enumerate directory entries
incrementally instead of loading a whole directory before checking the 10,000
entry limit. Skipped names also count, directories are closed on errors, and
temporary workspace cleanup is attempted on preparation failure. This may now
reject trees with many skipped directories or entries that formerly fit only
because skipped names were not counted. Existing per-file, total-byte and depth
limits remain. Copying is still optimistic, not a filesystem snapshot or sandbox,
and parent substitution, escaped processes and partial cleanup remain possible.
Linux Node 18/20/22 tested; Windows, macOS and external CI unconfirmed.

### CDP render response validation (UI-01a)

Node render audit rejects CDP navigation errors, evaluation exceptions, missing
or malformed snapshots, connection and message failures, and invalid viewport
limits instead of returning an empty clean report. HTTP discovery and received
message text are capped at 2 MiB, probe result arrays and heading text are
bounded, and sockets are closed on failure. The WebSocket implementation may
buffer a frame before the limit is checked. CDP and target pages are trusted:
this is not an SSRF filter, browser sandbox, or security boundary. The original
version used a fixed wait and did not populate contrast or widow samples; see
the later real-browser follow-up below. Mock protocol and CLI failure tests ran
on Linux Node 18/20/22; real CDP requires Node 22+.

### Verify/mutation normal-exit process cleanup (QUAL-02g)

On POSIX, the shared Node command supervisor now sends SIGKILL to the shell's
process group after normal close, including nonzero exit. This covers same-group
background children that close captured pipes before the shell finishes. The
command's exit code and captured output remain unchanged. Background services in
the same group must not be expected to survive; trusted commands should wait for
all required work before exiting. A group ID could be reused between shell exit
and the signal; killing by group is best effort, not a sandbox or a guaranteed
process-tree cleanup. Detached/regrouped children, forced runner termination,
signal failures, races and Windows descendants remain outside the guarantee.
Linux Node 18/20/22 process and verify tests ran locally; macOS, Windows, native
supervisors and external CI are not verified by this change.

### Git diff path parsing (SEC-03ac)

Node's comment gate, integrity diff and coship now share C-quoted Git header
path decoding, preserve unquoted spaces and reject unsafe path components; Git
diff explicitly requests `a/` and `b/` prefixes. Real Git fixtures cover spaces,
quotes, Unicode and POSIX newline/tab/backslash filenames. Integrity findings
still normalize a literal POSIX backslash to a slash in displayed paths; other
Git settings, path encodings, pure renames and concurrent changes are not
fully addressed. This does not establish native parity or real-client behavior.
Linux Node 18/20/22 tested; Windows, macOS and external CI remain unverified.

### Node Git diff revisions (SEC-03ad)

`--diff` for the Node gate, harness and coship resolves one commit-ish to a
commit ID before calling `git diff`, rejects leading options, ranges and invalid
references, and passes an explicit empty pathspec separator. Annotated tags and
commit expressions remain supported. Ranges previously accepted by Git are now
rejected; coship Git errors exit 2 rather than silently passing. Outside a Git
repository the existing skip behavior remains. Git/repository trust, untracked
files, concurrent changes and native parity are not solved. Tested locally on
Linux with Node 18/20/22, not other platforms or external CI.

### Node Git rename handling (SEC-03ae)

Node diff forces `--no-renames --no-relative`, including when repository config
requests rename detection. A move is reported as a deletion and a full addition;
this allows coship to see protected source paths and may flag pre-existing
content at the new path. Binary attributes, non-text files, races, other Git
configuration and native parity remain outside this fix. Linux Node 18/20/22
were tested locally; other OS and external CI were not.

### Node staged index/worktree consistency (SEC-03af)

Before scanning a staged textual patch, Node gate and harness compare each
changed non-deleted file's stable working-tree bytes against the SHA-1 or
SHA-256 Git index blob ID. A mismatch, unsupported file type, missing file,
oversize source or unmerged index now fails with exit 2. Coship independently
refuses unmerged indexes, but does not need worktree equality. This intentionally
refuses partial staging, and clean filters or line-ending conversions can also
make bytes differ; stage the complete file or use a separate checkout. Binary
patches and Git-suppressed changes are not made scannable. Unstaged config and
attributes, paths outside the textual patch, concurrent index/filesystem edits
and changes after preflight remain outside the guarantee; reads are optimistic,
not a sandbox. Native parity is not claimed. Locally tested Linux Node 18/20/22;
Windows, macOS and external CI remain unverified.

### Deleted integrity inputs (QUAL-01j)

Node integrity diff retains deleted-file paths and removed lines. Deleting a
test with assertions can now trigger `integrity/assert-drop`; deleting a
harness configuration or guardrail-bearing instruction alongside production
changes can trigger `integrity/harness-tamper`. Because rename detection is
disabled, a moved test can trigger assert-drop even if its assertions survive
elsewhere. The rules remain heuristics; binary patches, semantic equivalence,
native parity and real-world precision are not established. Locally tested on
Linux Node 18/20/22; other platforms and external CI remain unverified.

### Strict UTF-8 Git diffs (SEC-03ag)

Node diff consumers decode Git patch bytes as strict UTF-8, and validate quoted
path octal bytes and C escapes without replacement. Malformed input fails with
exit 2, including invalid POSIX filenames and changed text in legacy encodings;
valid Unicode names remain supported. Binary patches and attributes, races and
native parity are not addressed. Linux Node 18/20/22 were tested locally;
Windows, macOS and external CI were not.

### Missing Git is not a non-repository (SEC-03ah)

Node Git discovery no longer treats an `ENOENT` spawn or missing working
directory as evidence of a non-repository. Scan/diff/harness, coship and MCP
report errors when Git is unavailable; a genuine non-repository still uses its
existing fallback when Git runs. Consequently full scans that formerly worked
without Git now require it. Detection still depends on Git stderr and does not
protect against an untrusted executable or all locale/configuration behaviors.
Linux Node 18/20/22 were tested; other OS and external CI remain unverified.

### Git binary attributes and text patches (SEC-03ai)

Node diff uses NUL-delimited Git numstat to identify binary-reported source,
integrity, baseline and harness paths, then requests a literal-path `--text`
patch. This exposes UTF-8 text hidden by attributes such as `-diff` to the gate,
integrity and coship. Up to 256 such paths and 64 MiB aggregate Git output are
accepted; larger cases fail, and the extra Git processes add overhead. The
mutation selector requests text patches for selected files and rejects NUL.
Other binary formats are not scanned; for normal diff a NUL in the forced patch
is still skipped, including potentially relevant coship paths. This does not
fix binary content, all Git attributes or snapshot races between commands.
Linux Node 18/20/22 were tested locally; other OS, real clients, native parity
and external CI remain unverified.

### Refuse NUL patches and unmerged indexes (SEC-03aj)

For Node staged and reference diffs, the bounded forced patch of a relevant
binary-reported source, harness or baseline path now fails with exit 2 if it
contains NUL instead of silently skipping it. An unmerged Git index also fails
reference diff, harness and coship, as already done for staged mode. This can
reject genuine binary files with source extensions. A NUL outside the emitted
hunks, non-NUL binary encodings, files outside the classified paths, Git/config
and filesystem races remain outside the guarantee. Linux Node 18/20/22 tested;
other OS, native parity and external CI are unverified.

### Node MCP JSON-RPC validation (MCP-01b)

Node validates JSON-RPC version, method, string/safe-integer IDs and structured
request parameters. Invalid envelopes return -32600; invalid method parameters
return -32602. Notifications do not execute tools or alter protocol selection;
requests using the notification namespace are invalid. `slop_explain` requires a
non-empty string rule ID. Sequential and batch process tests cover recovery.
At that point pre-initialize requests and repeated initialization remained
accepted; MCP-01e later introduced a stricter state machine for Node and native.
Full interoperability is not claimed. Tested locally on Linux Node 18/20/22,
not other OS or CI.

### Generated attribute precedence (SEC-03ak)

For Node's supported root `.gitattributes` subset, the last assignment to
`linguist-generated` wins, including unset and unspecified; a directory-only
pattern no longer grants an exemption recursively. If any nested
`.gitattributes` exists above a candidate file, the root attribute exemption is
withheld rather than interpreting that nested file. This conservative rule can
increase findings, even when the nested file only contains unrelated settings.
Nested reads are optimistic, UTF-8/regular-file checked, at most 4 MiB each,
16 MiB aggregate, 10,000 directories and 128 ancestor levels per context.
Caching and all filesystem checks remain race-prone. Glob syntax is not full Git
semantics; Git info/global attributes, macros, nested positive exemptions and
Git's own reads of nested FIFOs were not handled by this wave; SEC-03ap later
added a static preflight. Native root precedence and conservative nested
handling were subsequently added in SEC-03an; complete
parity, real clients, other OS and external CI remain unverified.

### Native generated attribute precedence (SEC-03an)

Native now preserves the last root `linguist-generated` assignment, including
unset and arbitrary non-true values, rather than collecting only positive patterns.
For a matching root exemption, any nested `.gitattributes` withholds the
exemption. SEC-03ao subsequently changed the native CLI to read and validate
nested metadata, cache ancestor checks and report errors rather than silently
scanning through unsafe inputs. On supported Unix, snapshots are limited to
4 MiB per file, 16 MiB aggregate and 10,000 directories per context; malformed
UTF-8, NUL, symlinks, hardlinks, special files and detected changes fail closed.
The native pre-tool path checks metadata before state changes and delegates on
unsupported or unsafe inputs. Windows native currently rejects an existing
nested attributes file even if valid: safe native snapshots are unsupported. Native
staged/diff Git commands can read a nested FIFO under races or through other
attribute locations; SEC-03ap added a static preflight before content diff, but
neither approach is race-free. The glob subset, global/info attributes and
nested positive exemptions remain incomplete. Cross-engine scan, integrity, architecture, drift, clones, harness, fix,
staged, diff, MCP and hook fixtures passed locally on Linux; Windows/macOS, actual
clients and external CI have not been verified. Native Rust tests/build used a
third-party toolchain and patched sources, not a trusted locked release build.

### Git attribute preflight before diff (SEC-03ap)

Node's scan/harness/coship diff adapter and mutation selector, and native's
shared diff adapter and staged preflight, now inspect static metadata for root
`.gitattributes`, Git's resolved `info/attributes`, the configured
`core.attributesfile` or ordinary absolute XDG/HOME default, and ancestors of all
index and selected base-commit tree paths **before** Git content diff. A worktree
`git diff --name-only` can itself consult attributes, so the preflight instead
uses bounded `ls-files --cached` and `ls-tree` output. An unborn HEAD has no
base tree. Each list is capped at 32 MiB and 100,000 paths; paths must be UTF-8,
relative and bounded, with at most 128 ancestor levels and 10,000 checked
directories. Regular attributes must be at most 4 MiB; symlinks, non-regular
files and (on Unix) multiple hard links are rejected. Node's existing root
snapshot also validates text; this new Git preflight checks metadata, not the
contents of every nested file. Native non-Unix link counts are not verified.

This is intentionally conservative: an unsafe attributes file above an
unchanged tracked path can block the diff. The index/tree and filesystem can
change between checks and use; system attributes, unusual Git HOME/default
resolution, untrusted Git output, other Git commands, Git descendants and all possible configuration paths are
not sandboxed. Git enumeration or later commands can still hang on other inputs;
non-POSIX native process supervision remains weaker. Tests used real Git on
Linux, including static FIFOs, hardlinks, symlinks, configured and XDG global
attributes, deletions, new paths, unborn HEAD and a linked worktree, plus malformed fake-Git outputs. Node 18/20/22 and
native Linux passed locally. Rust used a third-party compiler and patched
dependency sources; Windows/macOS and external CI remain unverified.

### Challenge across Node diff and hooks (QUAL-01k)

The 48-case synthetic challenge now runs through full scan, real Git staged
and reference diffs, and individual pre-tool Write payloads. Selected-rule
results for Linux Node 18/20/22: full and staged TP=22 FN=2 FP=3 TN=21;
pre-tool TP=6 FN=18 FP=1 TN=23 because it only reports error-severity rules.
The test asserts staged/reference equality for these samples and checks a rule
override; it does not gate on the human labels or equate warnings to blocked
edits. Labels are not independently reviewed, examples are not representative,
and other rules may fire. No real agents, native diff parity, non-Linux OS or
external CI are claimed.

### Repository-wide conventional generator discovery (REG-02c)

The Node generator CI inventory discovers tracked and untracked non-ignored
`gen-*.mjs` files throughout the Git working tree and rejects unsafe names and
non-regular candidates before checking literal CI steps. Tests cover nested,
untracked, ignored and hostile entries. It still cannot discover unconventional
names, establish source/output mappings, interpret job reachability, validate
semantic correctness or prove remote CI ran. It requires Git. A full local generator sweep exposed stale native flags and
Node-derived generated/breaker fixtures; these were regenerated and the Rust
matcher and pure/persistence test split adjusted. All 63 `--check` commands
pass on Node 22. A later Linux Rust 1.88 workspace test passed with a third-party
npm-distributed toolchain and locally patched GitHub tag dependencies, not the
locked crates.io archives. Linux Node 18/20/22 discovery tests passed; trusted
`--locked` CI and other platforms remain unverified.

### Local native staged and MCP follow-up

The native JSON-RPC handler now checks envelopes, safe IDs and params before
executing tools or changing negotiation state; tests compare it to the Node
handler, and the one-shot evaluator rejects an empty explain rule. This is not a
complete lifecycle implementation or evidence of real client interoperability.
Native staged scans preflight changed index entries against bounded worktree
snapshots and reject unmerged indexes, changed/missing files and unsupported
entry modes. Tests cover Git SHA-1/SHA-256, binary changes, deleted files and
symlinks on Linux. This is an optimistic snapshot, not atomic; non-POSIX safe
file reading is unsupported and Git filters can cause refusals. Native diff
semantics, especially binary patches, path decoding, and races, remain different
from Node and require further work. The local Linux release build passed the 48
Node commands through `gen-oracle --diff-bin` in the rust-core workflow after
fixing protocol fixtures, but was built using unverified npm toolchain binaries
and GitHub tag source patches rather than the original locked crates.io inputs.
Remote CI, actual clients and other platforms are not established.

### Native diff hardening follow-up

Native scan, integrity, harness, changed-file layers and mutation selection now
share the same Git diff input: single resolved commit, no external diff,
textconv or rename detection, unmerged-index rejection, strict UTF-8 and path
validation, plus text patches for relevant binary-reported files. NUL in a
forced patch is rejected. Native integrity now retains deleted test/harness
entries and decodes quoted paths. On Unix an optimistic bounded source preflight
rejects obvious unsafe inputs; it cannot close races with subsequent reads.
Linux fixtures compare Node and native on revisions, binary attributes, deleted
paths, malformed filenames, symlinks and conflicts; fake Git tests malformed
headers, incomplete numstat and the output limit. The local Rust 1.88 workspace,
all-features clippy and release build passed with a third-party npm toolchain
and GitHub tag patches, not independently verified `--locked` crates.io inputs.
The 49 native workflow commands through the oracle plus the new process test
passed locally. Git output bounding is weaker on non-POSIX targets; byte content
outside emitted hunks, non-NUL binary formats, Git configuration and races are
not comprehensively resolved. Other platforms, real clients and remote CI remain
unverified.

### CDP real-browser and load follow-up (UI-01b)

The Node render audit now waits for the matching frame/loader `load` lifecycle
event at each viewport. Missing loader IDs and load timeouts are errors rather
than clean results. This is not a guarantee of stable post-load SPA state, fonts,
animations, network activity or DOM. The probe samples visible direct-text
candidates with simple opaque RGB backgrounds and excludes many ambiguous
styles; it measures wrapped single-text-node horizontal headings using bounded
word ranges. The 20-heading, 50-target and 50-contrast-candidate caps mean
findings can be missed; gradients, transparency, overlays, pseudo-elements,
complex text markup, shadow DOM and frames are not a full WCAG analysis.

`tests/ui/real-browser.mjs` exercised localhost fixtures at 375 and 1280 pixels,
including real CLI output, overflow, small buttons, simple contrast and widow,
slow streaming load and a timed-out response. It ran on Linux Node 22 with
Chromium 158.0.8127.0 from a third-party npm distribution, locally built NSPR
and additional third-party NSS libraries; `--no-sandbox` was explicitly enabled
for this isolated test. This does not establish provenance or security of that
browser, broader page coverage, or browser/OS compatibility. CI attempts the
smoke only when Chrome is installed and reports a skip otherwise; actual CI
execution is not confirmed. Do not browse untrusted pages without an appropriate
sandbox; this audit itself is neither a network filter nor a browser sandbox.

### MCP session state (MCP-01e)

The [MCP 2025-06-18 lifecycle](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/e1effa02221f6406a7ae04940df16801c9e16351/docs/specification/2025-06-18/basic/lifecycle.mdx)
requires an initialize request and an initialized notification; the gating below
is this project's conservative policy, not a claim that every rejection is a
specification requirement.

Node and native stdio servers now negotiate once per process. They allow ping
before readiness, but reject other requests with -32002 until a successful
`initialize` response and `notifications/initialized`; repeated `initialize`
is rejected without changing the version. Early, malformed or duplicate ready
notifications have no effect. If a batch contains an `initialize` method, its
initialized notification is ignored so that a new notification must follow
the batch response. The batches still run sequentially and are not atomic.
This strict policy intentionally rejects clients that omit the notification or
try to reinitialize an existing process. Version negotiation and notifications
are not a complete MCP schema: initialize currently validates the protocol
version but not all client capability and implementation fields. Supported
versions, shutdown, cancellation, other transports, full client behavior and
real client applications require separate validation. Lifecycle process tests
and SDK 1.32.2 interop passed on Linux; Windows/macOS and external CI were not
run. Rust checks used a third-party toolchain and patched GitHub tag sources,
not a trusted locked crates.io build.

### MCP tool argument validation (MCP-01f)

Node and native reject unknown argument keys, explicit null arguments or null
optional fields, incorrect types, empty `ruleId`, and unsupported harness
layers or formats as tool errors before executing the tool. Omitted optional
arguments still use defaults. The advertised tool schemas now forbid unknown
properties and declare a nonempty rule ID. Previously some nulls and unknown
keys were silently ignored, so clients using them must be corrected. Tests
exercise rejected and valid calls through both stdio servers and compare the
native one-shot explain/baseline evaluator with Node. This does not validate all
MCP envelope and lifecycle schemas or prove compatibility with real apps.
Local native tests use third-party Rust and GitHub tag patches, not the locked
crates.io build; other platforms and remote CI remain unverified.

### Harness adapter declarations (REG-01)

Installer planning, doctor hook surfaces and generated harness inventory now
share project-owned adapter declarations for hook strategies, events and modes,
rule strategies and printed snippets. Registry shape, selected events, rule
formats, marker fields and safe relative paths are checked before installation.
The installer also refuses duplicate or overlapping selected targets, and resolves printed
paths before writing. Claude Stop/UserPromptSubmit remain explicit project
overrides because those events are not in the vendored registry's list.
Incompatible registry changes require an intentional adapter update; equality
with registry metadata is not proof of actual client compatibility. Golden
fixtures, install/doctor tests and injected registry-drift tests passed on Linux;
Node 18/20/22 focused tests passed. File-system races, non-transactional
multi-file publication, real clients, macOS/Windows and external CI remain open.

### Windows optimistic read snapshots (SEC-03 follow-up)

The Windows native reader now checks path components for reparse points and
uses an `OPEN_REPARSE_POINT` handle, disk file type, volume and file index,
link count, file size, attributes and creation/write/change times. It bounds
reads and compares independently opened handles before and after the read;
unsupported handle information fails closed. Source, config, baseline and root
attributes now use this reader on Windows as well as staged consistency and
nested attributes. The Node hook resolves Windows short/long aliases for
existing files and missing leaves before matching repository-relative generated
rules, after the normal source path check.

These are optimistic checks, not an atomic snapshot: component checks can race,
filesystems may provide unreliable identities or timestamps, and network or
hostile filesystems have not been validated. Windows native writes and other
Git paths still have separate weaker implementations; the native pre-tool
continues to delegate on Windows. A cross-target compile check used a third-party
Rust toolchain; additional Windows adversarial filesystem tests and external
review are still required. GitHub run 47594541137 passed locked Rust workspace
and Windows handle/junction tests, plus deflate and staged-rhythm differential
jobs on Windows Node 18/20/22. That run still failed other Windows and macOS
checks; a green matrix and broad Windows parity are not established.
