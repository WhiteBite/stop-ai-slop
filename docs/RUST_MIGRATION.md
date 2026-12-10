# Rust Native Core Migration Guide (`stop-ai-slop` v3)

Current status and acceptance criteria are tracked in `docs/BACKLOG.md` and
`docs/V4_REMAINING.md`; the milestone sections below are plans, not release claims.

This document describes the Rust migration of `stop-ai-slop`. Rust functionality
is implemented and tested directly; the Node differential oracle remains a useful
compatibility check, not a blanket requirement for byte-for-byte parity. Known
behavior changes must be deliberate and documented, and release decisions still
require functional, security, platform and installation coverage.

## 1. Why Full-Core Rust (Not Single-Function FFI)

The Node implementation (`skill/scripts/scan.mjs`) is intentionally zero-dependency and runs everywhere Node >= 18 exists. Moving the engine to a native Rust binary addresses three bottlenecks that partial FFI cannot solve:

1. **Hook cold-start latency:** `PreToolUse` / `PostToolUse` hooks spawn on every agent file edit. Node startup adds up across hundreds of tool calls; a native binary is intended to reduce that overhead. The cold-start target remains unverified.
2. **In-process AST & resolver stack:** Deep Layer 5 checks (`arch/type-tangle`, `arch/field-leak`, `arch/shallow-module`, structural AST clones) require embedded `tree-sitter` grammars, `oxc_resolver`, and parallel `rayon` traversal without spawning external processes.
3. **Planned single-binary distribution:** Standalone binaries via GitHub Releases, Homebrew, and npm platform `optionalDependencies` (`@stop-ai-slop/linux-x64`, `@stop-ai-slop/darwin-arm64`, `@stop-ai-slop/win32-x64`) with transparent fallback to `skill/scripts/scan.mjs`.

## Current implementation status

The workspace currently contains `slop-core`: baseline v2 fingerprinting and
masking, SHA-256, Unicode marker/fix primitives, language profile tables and
comment classification, scoped suppressions, generated-file handling, source
decoding, multiset edit deltas, L1 Unicode/security checks and a **partial**
comment detector. The latter covers comment runs and summary headers, long
comments, numbered steps, dividers, Markdown, opener and TODO markers, cross-file
references, changelog and plan narration, research citations, ticket patterns,
obvious comments, AI vocabulary density, and unsafe diff suppressions.
`detect_selected` combines these checks with security findings in Node order;
its behavior is tested against Node fixtures, but full scanner parity is not yet
established. Profile and rule metadata are generated from the Node source.
The ECMAScript patterns are generated from the Node source and evaluated with
`regress` over UTF-16 code units. Rust tests compare these components against
Node-derived fixtures, including suppression, diff and report formatting. `slop-format` implements text, RDJSON,
SARIF and agent reports. `slop-integrity` implements the file-local integrity
checks and unified-diff checks (including assertion removal, harness tampering,
baseline growth, and scope creep), with Node-derived component fixtures.
`slop-ui` contains Node-tested CSS color, WCAG contrast and static file-local
UI checks and wiring snapshots, with CSS/Markdown/JSON design context discovery. `slop-clone` ports
token-normalized exact clones, near-clone drift and clone metrics. `slop-arch`
contains iterative strongly connected components, weighted cycle witnesses,
raw JS/TS, Python, Go and Rust import extraction, local import resolution,
tsconfig/jsconfig and Go module loading, barrel unwrapping, cycle and layer
checks, file/directory size checks, forbidden-capability checks and hotspot
analysis. These components are Node-fixture tested and exposed in the native
CLI, including architecture configuration and `--hotspots`. External
architecture engines remain unsupported and are rejected. Unlike Node, the
native architecture scan rejects malformed or unsupported tsconfig/jsconfig
JSON instead of ignoring it; this avoids silently dropping aliases.
`slop-drift` contains dependency-manifest parsing, unresolved-import checks and
documentation-reference checks, exercised with Node-derived fixtures and through
`--drift`. Its Node builtin list is a Node 22 snapshot and may differ from other
Node versions. Like native architecture, native drift rejects malformed or
unsupported tsconfig/jsconfig rather than silently ignoring aliases. The fixture
suite and CLI comparisons do not establish parity on all repositories.

`slop-hook` provides the building blocks for experimental POSIX native
pre-tool, prompt-guard and restricted stop-guard CLI modes and launcher. Their restricted supported subsets and explicit Node
fallback are described in `docs/V4_REMAINING.md`. The launcher is opt-in and
requires a trusted user-supplied binary; ordinary installations still use Node.
Process-level differential tests pass on Linux, but complete config/protocol
parity, state concurrency, real harness validation and distribution remain open.

The experimental `stop-ai-slop` executable supports `scan`, `--integrity`,
`--prose` (without optional rhythm analysis), `--ui` (static checks, wiring snapshots
and plaintext browser/CDP rendering),
`--clones` (including `--near-clones`), `--drift`, `--arch` (cycles, layers, forbidden
capabilities, hotspots, file/directory limits), `--staged`, `--diff`, `--explain`,
`--policy`, `--version`, a combined `--harness`, `--stdin-path`, the four report
formats, a conservative experimental `--fix`, native `--detbench`, experimental POSIX `--verify`/`--mutate`, read-only `--mutation-plan`, v1 receipt checks, baseline masking and full-root baseline write/prune for L1, and selected configuration keys (including
`harnessRules`). Unimplemented modes and configuration sections are rejected.
All 55 cases in the oracle, including the drift workspace cases, are checked
directly against the native executable; `test-native-l1.mjs` and
`test-native-prose.mjs`, `test-native-ui.mjs`, `test-native-clones.mjs` and
`test-native-arch.mjs` and `test-native-drift.mjs`
additionally compare output and exit codes across
formats and selected configurations. The default native build rejects `--rhythm`
and `proseRhythm: true`; an opt-in `node-deflate` CLI feature supports them for
experimental differential testing (`test-native-rhythm.mjs`). Cross-platform
results and a Node version contract are still pending. Experimental static UI
`--before` / `--kept` snapshots are implemented. Browser/CDP rendering is
implemented for plaintext localhost endpoints; TLS-proxied CDP transport remains
rejected. JSON design token files that cannot be parsed are rejected (Node
ignores malformed files). These checks do not prove
complete parity. It is not a replacement for the Node CLI: full CLI parity,
fixes, complete hooks, other layers, MCP compatibility, Deep Type Graph, cold-start benchmarks, and
packaging are unfinished. The native CLI includes an experimental stdio MCP server
with the four tools; its limitations are described in `docs/V4_REMAINING.md`. The Node CLI remains the only supported runtime.

Run `cargo test --workspace --locked`,
`cargo clippy --workspace --all-targets --locked -- -D warnings`, and
`cargo build -p slop-cli --release --locked` followed by
`node skill/scripts/rust/test-native-l1.mjs target/release/stop-ai-slop` and
`node skill/scripts/rust/test-native-prose.mjs target/release/stop-ai-slop` and
`node skill/scripts/rust/test-native-ui.mjs target/release/stop-ai-slop` and
`node tests/native-ui-snapshot/test.mjs target/release/stop-ai-slop` and
`node skill/scripts/rust/test-native-clones.mjs target/release/stop-ai-slop` and
`node skill/scripts/rust/test-native-arch.mjs target/release/stop-ai-slop` and
`node skill/scripts/rust/test-native-drift.mjs target/release/stop-ai-slop` and
`node skill/scripts/gen-oracle.mjs --diff-bin target/release/stop-ai-slop`. The generators
`gen-rust-rules.mjs`, `gen-rust-fingerprints.mjs`, and the scripts under
`skill/scripts/rust/` support `--check` and `--write`.

## 2. Crate Architecture & Module Mapping

```text
Cargo.toml (workspace)
crates/
  slop-core/       <- skill/scripts/src/{rules,markers,profiles,detect,generated,baseline,config,fix,paths}.mjs
  slop-integrity/  <- skill/scripts/src/integrity/checks.mjs
  slop-prose/      <- skill/scripts/src/layers/prose/checks.mjs
  slop-ui/         <- skill/scripts/src/layers/ui/{checks,wcag,tokens,render}.mjs (partial)
  slop-clone/      <- skill/scripts/src/clone/checks.mjs
  slop-arch/       <- skill/scripts/src/arch/{graph,imports}.mjs (partial; external bridge/Layer 5 remain)
  slop-drift/      <- skill/scripts/src/drift/checks.mjs
  slop-format/     <- skill/scripts/src/{report,picture,harness-rules}.mjs
  slop-cli/        <- skill/scripts/src/{cli,harness,pretool,gate,spinner,mcp,doctor,git,diffgate}.mjs
```

Recommended crates (MIT / Apache-2.0):
- CLI & serialization: `clap` (derive), `serde`, `serde_json`, `serde_yml`, `sha2`
- File discovery & parallelism: `ignore`, `rayon`, `globset`
- Regex & Unicode: `regex`, `unicode-normalization`
- Architecture & AST (M3+): `tree-sitter`, `tree-sitter-typescript`, `tree-sitter-javascript`, `tree-sitter-python`, `tree-sitter-go`, `tree-sitter-rust`, `tree-sitter-kotlin-ng`, `oxc_resolver`

## 3. Differential Oracle Contract

The canonical behavioral oracle lives in `tests/oracle/v2-oracle.json`, generated and verified by `skill/scripts/gen-oracle.mjs`:

```bash
# Regenerate oracle after intentional behavior changes
node skill/scripts/gen-oracle.mjs --write

# Verify Node implementation matches oracle (runs in CI and --self-test)
node skill/scripts/gen-oracle.mjs --check

# Differential-test a candidate Rust binary against every oracle case
node skill/scripts/gen-oracle.mjs --diff-bin ./target/release/stop-ai-slop
```

Use the oracle to identify compatibility differences, not as the sole correctness
criterion. Run the native `--detbench` against `detbench-corpus.json` for the
currently represented rules; broaden positive, false-positive and security cases
before treating its score as an engine-wide quality measure.

## 4. Incremental Milestones

| Milestone | Scope | Exit Gate |
|---|---|---|
| **M1: Core Parity** | `slop-core` + `slop-format` + `slop-cli` (`scan`, `--staged`, `--diff`, `--pre-tool`, `--fix`, `--explain`, `--format text/json/sarif/agent`, baseline v2, `.stop-ai-slop.yaml`, circuit breaker) | Direct native functional/security suites; review oracle differences; expand detbench beyond its current single-rule corpus; measure cold-start < 10 ms |
| **M2: Integrity & Drift** | `slop-integrity` (6 rules) + `slop-drift` (unresolved imports & doc refs) + MCP stdio server (`slop_scan`, `slop_explain`, `slop_baseline`, `slop_harness`) | Native L2/L4 functional and adversarial tests, compatibility review and MCP protocol/client suite (2024-11-05 / 2025-11-25 / 2026-07-28) |
| **M3: Tree-Sitter Arch & Clones** | `slop-arch` with `tree-sitter` + `oxc_resolver` + `rayon` (`module-cycle`, `layer-boundary`, SLOC `long-file`, `wide-directory`, plus Layer 5 `type-tangle`, `field-leak`, `shallow-module`, `clone/block-dup`) + incremental cache | Native L3 functional and adversarial tests, compatibility review and < 200 ms on a measured 2,000-file TS monorepo |
| **M4: Packaging & Rollout** | Cross-compiled release artifacts (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `win32-x64`) + Node launcher wrapper that execs native binary when present and falls back to `skill/scripts/scan.mjs` | Zero-regression install on Node-only environments; co-ship gate intact |

## 5. Co-Ship & Compatibility Invariants

- Never break `stop-ai-slop.baseline.txt` v2 SHA-256 fingerprint format (`fp:<16-hex>`).
- Keep `skill/scripts/scan.mjs` as the portable fallback runtime so environments without prebuilt binaries continue working with zero setup.
- Keep `schema/stop-ai-slop.schema.json`, `detbench-corpus.json`, and `tests/oracle/v2-oracle.json` as the shared single source of truth across Node and Rust.
