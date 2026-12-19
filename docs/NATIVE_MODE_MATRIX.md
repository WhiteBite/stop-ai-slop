# Native CLI mode matrix

This is a dispatch and exclusion inventory for the **experimental direct native
executable**, not a blanket parity claim. The npm shim prefers a native platform
binary when one is installed and otherwise uses Node (`node skill/scripts/scan.mjs`).
One coverage exception is deliberate: a staged hook invocation whose diff touches a
test file uses Node while any experimental test rule is active, because the Rust
test-layer port is deferred. A user invoking the native binary directly gets no
automatic Node fallback. The table describes current decisions, not future ports.

Sources of truth: the Node lexer (`skill/scripts/src/gate/cli-spec.mjs:155-238`,
76 flags in `KNOWN_FLAGS` at `skill/scripts/src/runtime/cli.mjs:175`) and the
native parser/dispatch (`crates/slop-cli/src/main.rs:237-431` parser,
`1839-1922` early dispatch and mode dispatch).

Status legend:

- **implemented** — parsed and semantically wired in native
- **partial** — implemented with restrictions stated in the evidence column
- **conditional** — implemented only in specific builds/platforms
- **refused** — active Node flag the native binary rejects with exit 2 and
  `unsupported native option` on stderr (`main.rs:427-431`)
- **explicit refusal** — valid implemented-mode surface whose remaining scope is
  intentionally unported; the mode parses and then fails with a dedicated error
- **validation-only** — internal validation surface, intentionally excluded
  from the public parity contract (see decisions below)
- **cut** — removed from both implementations in 56d7e8c; listed so nobody
  re-files it as a gap

## Scan modes and output options

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| positional file scan (default) | implemented | `main.rs:431` paths, scan pipeline `990+` |
| `scan` legacy prefix | implemented | stripped before parsing, `main.rs:232-234` |
| `--staged` | implemented | `main.rs:325-334`, dispatch `1056` |
| `--diff` / `--diff=` | implemented | `main.rs:335-362`, dispatch `1057` |
| `--format` / `--format=` | implemented | all four formats text/json/sarif/agent, `main.rs:237,426,594,1954-1963` |
| `--lang` | implemented | en/ru validation, `main.rs:238-243` |
| `--strict` | implemented | exit severity and agent/text output, `main.rs:424,1955-1968`, `slop-format/src/lib.rs:235` |
| `--terse` | implemented | agent output only, `main.rs:425`, `slop-format/src/lib.rs:386-434` |
| `--annotations` | implemented | text-output workflow annotations, `main.rs`, `slop-format` |
| `--fix-suggestions` | implemented | scan/stdin-path suggestions, including safe prose subtraction, `main.rs`, `fix.rs` |
| `--import` | refused | Node scan/baseline-prune import paths |
| `--path-base` | refused | Node output path base cwd/repo |

## Baseline editing

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--baseline-write` | implemented | `main.rs`, `baseline_edit.rs`; `--force`/`--merge`/`--reset` are wired; `--import` remains refused |
| `--baseline-prune` | implemented | `main.rs`, `baseline_edit.rs`; no `--import` support |
| `--force` | implemented | baseline-write modifier |
| `--merge` | implemented | baseline-write modifier for scoped writes |
| `--reset` | implemented | baseline-write reset escape hatch |

## Fix

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--fix` | implemented | all 9 FIXABLE_RULES plus safe prose subtraction, byte-identical vs Node on the differential corpus (`docs/V4_REMAINING.md:110`), `main.rs:257,1919` |
| `--dry-run` | implemented | only valid with `--fix`, `main.rs:324,545-546` |

## Analysis modes

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--arch` | implemented | `main.rs:365` |
| `--integrity` | implemented | `main.rs:363` |
| `--report-unused-ignores` | implemented | `main.rs`, `unused_ignores.rs`; neutralized re-scan through the comment and integrity engines, byte-compared against Node in `tests/native-unused-ignores/test.mjs` |
| `--drift` | implemented | `main.rs:366` |
| `--clones` | implemented | `main.rs:409` |
| `--harness` | implemented | `main.rs:364` |
| `--hotspots` | implemented | `main.rs:367` |
| `--near-clones` | implemented | `main.rs:410` |
| `--clone-min-lines` | implemented | validated >= 4, `main.rs:411-420` |
| `--max-file-lines` | implemented | `main.rs:377-392` |
| `--max-dir-entries` | implemented | `main.rs:377-392` |
| `--max-function-lines` | implemented | `main.rs:377-392` |
| `--arch-engine` | partial | only the `native` value is accepted; `auto` and `deslop-please` are rejected with a dedicated error, `main.rs:368-373` — intentional, see decisions below |
| `--layers` | implemented | JSON inline or file, `main.rs:374-376,1392-1420` |

## UI

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--ui` | partial | static checks plus browser render findings when `--render` is present, `main.rs`, `slop-ui/src/render.rs` |
| `--before` / `--kept` | partial | file-scope static snapshots, text output only, mutually exclusive, `main.rs:403-408,436-448` |
| `--render` | partial | live CDP render audit at 375/1280 px against plaintext browser-level `ws` or `http` endpoints; TLS transport is rejected explicitly, `slop-ui/src/render.rs` |
| `--cdp` | partial | endpoint selector for `--render`; browser-level ws URLs are accepted, page-level ws URLs are rejected, TLS transport is rejected explicitly |

## Prose

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--prose` | implemented | `main.rs:393`, threaded at `1722` |
| `--pr-body` | implemented | `main.rs:421` |
| `--commit-msg` | implemented | `main.rs:422` |
| `--input` | implemented | `main.rs:423` |
| `--rhythm` | conditional | requires the `node-deflate` build feature; default builds reject it with a dedicated error, `main.rs:394-401` — see `NATIVE_RHYTHM_POLICY.md` |

## Receipts, verify, mutation

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--verify` | implemented | Unix and Windows implementations behind platform process primitives, `verify.rs`; not a sandbox |
| `--cmd` | implemented | with `--verify`, `main.rs:290` |
| `--verify-timeout-ms` | implemented | 1-1200000 validated, `main.rs:297-306` |
| `--check-receipt` | implemented | `main.rs:259`, `receipt::check` |
| `--receipt` | implemented | `main.rs:307-313` |
| `--max-age` | implemented | `main.rs:314-323` |
| `--mutate` | implemented | Unix and Windows execution plus explicit diff-scope selection, `mutation.rs`; process cleanup remains best effort, not a sandbox |
| `--test-cmd` | implemented | `main.rs:263-269` |
| `--max-mutants` | implemented | 1-1000 validated, `main.rs:270-279` |
| `--mutation-timeout-ms` | implemented | 1-1200000 validated, `main.rs:280-289` |
| `--no-receipt-required` | refused | Node stop-check modifier |

## Meta modes

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--explain` | implemented | `main.rs:245-251,1891` |
| `--policy` | implemented | `main.rs:252,1908` |
| `--version` / `-V` | implemented | `main.rs:253,1912` |
| `--detbench` | implemented | shared corpus, 181/181 (`docs/V4_REMAINING.md:114`), `main.rs:258,1920` |
| `--stdin-path` | implemented | `main.rs:254,1916` |
| `--mcp` | partial | full stdio server exposing all four tools (`docs/V4_REMAINING.md:111`), but only as a bare invocation with no other arguments — exact-match early dispatch `main.rs:1877-1879`; `--mcp` combined with any other flag is refused |
| `--help` / `-h` | implemented | `help.rs`; native-specific layout mirroring the Node sections for the implemented subset only. The canonical-subcommand table is generated from the `cli_lex.rs` subcommand table filtered through the refusal list (refused modes and hook actions drop out), and the not-ported line is generated from `UNSUPPORTED_FLAGS`, so the output cannot advertise an unported flag. Short-circuits before `--version` and semantic validation like Node; `--lang` selects the EN/RU text |

## Installer, doctor, hooks — stable subset implemented

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--install` | partial | installs package scripts plus git `pre-commit`/`commit-msg` marker blocks with atomic replace and rollback; command selection mirrors Node (tracked scanner, package-manager command, otherwise a local scanner path only with `--allow-local-paths`). The local fallback is the native binary directly rather than `node scan.mjs`. Rule surfaces are outside this subset. |
| `--uninstall` | partial | ownership-aware removal of recognized current and legacy git hook blocks plus generated package scripts; modified or foreign blocks/scripts are kept |
| `--install-hooks` | partial | installs the native OpenCode project plugin and, only with `--epistemic`, Claude `PreToolUse`/`Stop` entries. Entries invoke `--pre-tool-native`/`--stop-check-native` directly. Codex, Devin, Copilot, Cursor and printed Gemini/Qwen surfaces remain Node-only. |
| `--uninstall-hooks` | partial | removes owned OpenCode/Claude entries without touching foreign content; Claude is again gated by `--epistemic` |
| `--install-rules` | explicit refusal | parsed as a valid mode, then exits 2 with a native-scope error; rules generation remains Node-only |
| `--uninstall-rules` | explicit refusal | parsed as a valid mode, then exits 2 with a native-scope error; rules removal remains Node-only |
| `--allow-local-paths` | implemented | git-install modifier; agent hooks already use direct native paths |
| `--hook-failure` | implemented | `open`/`closed` git hook wrapper generation and recognition |
| `--epistemic` | implemented | gates the optional Claude hook surface |
| `--doctor` | partial | checks native binary, git, repository, git hooks, Claude entries, OpenCode plugin, package scripts, config and baseline; it does not inspect the Node-only harnesses or deslop-please |
| `--ecosystem` | refused | Node-only diagnostic |
| `--pre-tool` | refused | hook surface; narrow framed native entry points (`--pre-tool-native-framed`, `main.rs:1839-1875`) are internal protocol, not this CLI flag — see `NATIVE_PACKAGING.md` |
| `--stop-check` | refused | hook surface; same framed-entry-point story as `--pre-tool` |

## Validation-only surfaces — excluded from the parity contract

| Flag | Native status | Evidence / restriction |
| --- | --- | --- |
| `--self-test` | validation-only | refused in native; internal Node detector health check |
| `--bench` | validation-only | refused in native; internal FP regression corpus |
| `--bench-write` | validation-only | refused in native |
| `--audit` | validation-only | refused in native; internal audit-log review |

## Subcommands — implemented

The native lexer ports the Node subcommand expansion verbatim
(`cli_lex.rs`, mirroring `cli-spec.mjs:5-52`): `fix`,
`baseline write|prune|merge|reset`,
`hook pre-tool|stdin-path|pre-commit|commit-msg|stop-check`,
`install`, `uninstall`, `bench`, `detbench`, `doctor`, `ecosystem`, `mcp`,
`explain`, `audit`, `mutate`, `policy`, `staged`, `diff`, `harness`, `arch`,
`integrity`, `drift`, `clones`, `ui`, `prose`, `verify`, `stop-check`,
`check-receipt`, `report-unused-ignores`, `help`, `version`, `self-test`.
An existing same-named file/directory shadows the subcommand and stays a
positional path, exactly like Node. Unknown bare words within Damerau
distance of a subcommand fail with the Node did-you-mean error; unknown
subactions and missing subactions produce the Node error messages.
Subcommands mapping to unported modes (ecosystem/…) reach the
refusal path with `unsupported native option`, never a positional scan; install and
doctor subcommands dispatch to the native subset above, and `help` renders the
native help text.

## Lexer parity — implemented

`cli_lex.rs` ports the Node lexer: generic `--flag=value` syntax, `--`
end-of-options (`-`-prefixed positionals gain a `./` prefix), `-h`/`-V`
aliases, duplicate-option rejection (except repeatable `--import`),
`flag does not take a value` for boolean `=`-forms, unknown-flag errors,
and exact validation messages/ranges for every value flag
(`--format`, `--lang`, `--path-base`, `--hook-failure`, positive integers,
`--clone-min-lines` >= 4, timeout/mutant ranges, `--max-age`).
`validate_command_semantics` is ported with exact messages: conflicting
modes in canonical order, `is only valid with` mode labels, `--dry-run`/
baseline modifier mode restrictions, positional rejection for `paths: "none"`
modes and the `--audit` count rule. One deliberate divergence: refused
(unimplemented) flags fail before semantic validation, so a refused flag
always produces `unsupported native option` regardless of combination —
including beside `--version`, which otherwise short-circuits like Node.
Another emergent divergence: `--` followed by a `--`-prefixed word errors
as a missing path (`--weird: path disappeared`) where Node reports
`unknown flag` through its cwd path-base adaptation; both exit 2.

## Cut surfaces — not gaps

Removed from both implementations in commit 56d7e8c; do not re-file as parity
gaps: `--diff-test`, `--trend` and drift-trend storage, prompt-guard/prompt
rewriting, trusted receipt v2 and `--verify --attest` machinery, MCP lint.
`--cache` and the `STOP_AI_SLOP_CACHE`/`STOP_AI_SLOP_CACHE_PATH` environment
variables are also cut: the cache was a verified no-op in Node (parsed and
destructured, never read), so the flag was removed from the lexer rather than
ported. None of these surfaces shipped in public npm v2.1.2.

## Decisions on ambiguous surfaces

1. **External arch engines (`--arch-engine auto|deslop-please`)** — Node
   bridges to the external `deslop-please` binary over SARIF
   (`arch/checks.mjs:215-238`). Recommendation: keep native limited to
   `native` permanently. The bridge exists to reuse a Node-ecosystem tool;
   a Rust binary shelling out to a Node CLI for its own core analysis
   inverts the migration. If external engines are ever wanted in native,
   they should be a new explicit surface, not parity with this flag value.
2. **`--render` / `--cdp`** — ported as a localhost-oriented plaintext CDP
   client in `slop-ui/src/render.rs`: bounded HTTP endpoint discovery,
   websocket handshake/framing/masking, throwaway-target isolation,
   frame/loader load matching, snapshot validation and the render finding
   evaluator. Real-browser parity is exercised by
   `tests/native-ui-render/test.mjs`. TLS-proxied `https`/`wss` CDP endpoints
   remain an explicit native restriction: Chrome/Edge do not expose TLS CDP
   themselves, and a zero-dependency TLS implementation is out of scope.
3. **`--report-unused-ignores`** — ported in the scan-engine wave.
   `slop_core::suppression` exposes the extraction/neutralization pipeline
   (`extract_ignore_directives`, `neutralize_directive_lines`) with the
   layered known-rule test, and `unused_ignores.rs` re-scans neutralized
   sources through the comment detector and the directive-blind integrity
   recheck (`FileOptions::ignore_directives`), matching findings against
   directive scopes exactly like `integrity/unused-ignores.mjs`.
4. **`--self-test` / `--bench` / `--bench-write` / `--audit`** — internal
   validation surfaces, not user-facing CLI. Recommendation: validation-only,
   permanently excluded from the public parity contract. Native refusal is
   the intended end state; the self-test corpus is Node's detector health
   gate and the bench/audit corpora compare Node output against human
   baselines, so porting them buys nothing.

`tests/native-compat/triage.mjs` compares the classification with every
current Node `KNOWN_FLAGS` entry, checks that each of the 10 refused flags
fails with exit 2, empty stdout and an `unsupported native option` stderr
message even beside `--version`, and exercises the native and Node help and
unused-ignore alternatives. It does not prove semantic parity, real client
integration or that all argument combinations are safe. Cross-platform CI
covers Linux, macOS and Windows with locked Rust builds, but coverage is test
evidence rather than proof. Native-only internal flags, including
`--mutation-plan`, `--mcp-tool-native` and the framed hook protocol, are not
Node CLI flags and are not classified by this inventory.
