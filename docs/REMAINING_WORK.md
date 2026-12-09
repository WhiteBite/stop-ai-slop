# Remaining work: current open backlog

> **Strategy supersession (2026-05):** `docs/STRATEGY.md` is binding where this
> index conflicts with it. Rust is the target runtime and Node the legacy
> implementation; an expansion freeze is in effect — validation and migration
> completion, not new surfaces. Experimental/lab items listed here are not
> release blockers or product commitments.

This is an index of every unchecked top-level item in `docs/BACKLOG.md`, not a
claim that every undiscovered defect is known. The backlog remains the source
of truth; `node tests/reference-links/backlog-inventory.mjs` checks that its
open IDs are represented here. Detailed limitations and prior evidence are in
`docs/V4_REMAINING.md`, `docs/RECEIPT_TRUST.md`, `docs/GENERATOR_MAP.md` and
`docs/HARNESS_SUPPORT.md`.

## Immediate release blockers

- Run Rust formatting, `--locked` workspace tests, all-features clippy, release
  build and native suites on a trusted Rust-capable runner. A local Linux Rust
  1.88 sweep now passes with a third-party npm-distributed toolchain and local
  dependency patches from GitHub version tags, but those sources were not checked
  against the locked crates.io archives; it is not a trusted release build.
- Arena branch `arena/f99c5b67-stop-ai-slop` was merged into `main` on
  2026-12-08 (198 commits, history rewritten to drop agent trailers); draft
  PR #11 was closed and the remote branch deleted. The last confirmed green
  CI remains GitHub `slop` run 47642389013 on `1a92bf7` — 22/22 jobs before
  the merge. The co-ship job uses a narrowly pinned PR #11 exception after a
  regression test exposed a real bug:
  a new duplicate in staged/diff could consume an old baseline fingerprint.
  Node and native now report added-line findings without baseline suppression;
  both passed the regression on Linux, Windows and macOS. The exception does
  not provide independent security review. Windows handle snapshot and junction
  tests passed, but broader adversarial tests remain necessary and native Windows
  writes use a separate legacy implementation. A green CI is not release readiness.
- No native binaries are released or enabled by default. Do not publish or
  claim client compatibility based only on mocks, local builds or checksums.

## Complete open-item index

| ID | Remaining work and completion evidence | Dependencies / limitation |
| --- | --- | --- |
| **REF-03** | Audit all remaining cited research and numerical claims against pinned primary sources; record license, claim, accepted/rejected idea, implementation and test. | 2026-12-08 audit pass applied priority corrections to `docs/ROADMAP.md`: removed nonexistent `ik-786/reward-hacking-detector`, corrected proctor noise-floor wording, caveman 65%→contested, WCAG 24px AA vs 44px AAA, license flags (context-mode ELv2, vercel-labs/agent-skills and karpathy-skills no LICENSE → ideas only), dated star counts. Still unverified: ~20 inspiration rows (ehmo/slopkit, humanizer-lint metrics, thinking-skills bundle, JordanGunn, etc.) — marked as needing pinning before use as evidence. No external corpus or third-party experiment reproduced. |
| **SEC-01** | Review and implement a trusted-verifier receipt protocol, protected issuer, snapshot binding, challenges/replay protection and adversarial validation. | v2 trusted-receipt protocol implemented in `skill/scripts/src/layers/verify/trusted.mjs` (~490 lines): Ed25519 over canonical JSON, keyring with rotation/revocation, `workspace-tree-v1` snapshot binding, atomic O_EXCL challenge store (replay protection), CLI `--attest*`/`--trusted-keyring`/`--dev-keygen`/`--issue-challenge`, rule `verify/trusted-receipt-invalid`, docs in `docs/RECEIPT_TRUST.md`; adversarial tests in `tests/receipt/trusted.mjs`. Verifier identity is now bound to the signing key (envelope.keyId == statement.verifier.keyId == keyring verifierId) with `--expect-verifier`/`--expect-key-id` consumer pinning; challenge consumed only when all checks pass. Node-only — Rust stays v1. Still external: production key custody, policy owner, native parity. |
| **SEC-03** | Audit remaining Node file/process/Git surfaces, nested attributes, bounded traversal and writer failures; test hostile inputs and races. | Fixed a real ReDoS: hostile `.stop-ai-slop.yaml` `ticketPattern`/glob patterns could hang the scanner via backtracking regexes — `assertSafeRegexSource` validates ticketPattern and `compileGlob` (linear NFA) replaced regex globs for arch/config paths; 330 parity cases in `tests/config/patterns.mjs`. The same `assert_safe_regex_source` guard is now ported to Rust `config.rs` (UTF-16 parity, tested against the hostile-pattern corpus). Still open: races, system/nonstandard global git attributes, remaining process/filesystem gaps; snapshots remain optimistic, not a sandbox. Native respects root precedence and fails closed on unsafe nested metadata; Windows handle-based reader tests and native smoke passed in CI, but security review is pending. Since the merge, the Windows `safe_write` snapshot path uses the bounded `stable_file` handle reader (4 MiB cap, reparse/hardlink checks) instead of an unbounded `fs::read`; the same-directory `replace` on non-Unix remains a separate optimistic implementation. Diff now has a static index/base-tree preflight, but races and system/nonstandard global attributes remain; other Git and filesystem gaps remain. |
| **SEC-02** | Design ownership, migration/uninstall and multi-file preflight/rollback for installer surfaces; exercise conflicts, interruptions, links and permission handling. | `applyInstallPlans` rolls back already-published plans on mid-sequence failure (`tests/harness-install/install-rollback.mjs`). New `ops/uninstall.mjs`: ownership-aware removal of hooks/rules/npm scripts/pre-commit — only our own content removed, foreign preserved; `stable-file.mjs` `sweepStaleTemps` recovers interrupted-install temp files; `install-files.mjs` gained `planInstallDelete`/`restorePlan`; tests `uninstall.mjs` + `temp-recovery.mjs`, docs in `docs/HARNESS_SUPPORT.md`. Still open: migration paths, Windows-specific edge coverage; writes remain optimistic, not transactional. |
| **INT-01** | Test installation, hook events, payloads, stdout/stderr, exit and fallback against actual versions of Codex, Devin, Copilot and Claude; extend to other advertised surfaces. | Registry entries and mocked adapters do not prove compatibility. Blocker on this machine: Claude Code 2.1.331 installed but not logged in (`claude -p` → "Not logged in"); Copilot is only a VS Code shim, GitHub Copilot CLI not installed; Codex/Devin/Cursor/Zed absent. Needs user login/install plus documented versions. |
| **REL-02** | Decide and verify supported platforms, architectures and ABI; test install, update, removal, trusted distribution, npm and skills.sh before release. | Windows verified: `npm pack` → install → `--version`/scan/`npx` shim → update over older version → clean uninstall; tarball file set correct (no tests/docs/native binaries); skills.sh metadata complete and `npx skills add --list` finds the skill (listing accrues from real installs, nothing to submit). publish.yml uses OIDC `--provenance`; native artifacts unsigned (no code signing anywhere). Still needed: Linux/macOS install runs, signing decision, release policy. |
| **MCP-01** | Validate lifecycle, version negotiation, errors, input bounds and stateful engine choice with real MCP clients; expand native/Node protocol parity. | Node/native require initialization and ready notification; tools reject unknown keys, nulls and invalid types, matching their advertised input schemas. Node `slop_scan`/`slop_harness` now return a clear `path does not exist` / `not a file or directory` error instead of a `git rev-parse` spawn failure when the path is missing (native already reported the OS error). Other parameter/schema validation remains partial. TypeScript SDK 1.32.2 smoke passed locally for both engines. Real-client evidence: official Python MCP SDK 2.3.0 (`tests/mcp/interop-python.py`) completed initialize (negotiated 2025-11-25), tools/list (4 tools), slop_scan success, missing-path error, schema rejection of unknown arguments, unknown-tool error and slop_explain — all on Windows/Node 24. Application-level clients (Claude Code, Cursor, Zed) and native-engine interop with this client remain unverified. Node↔Rust parity is now mechanically pinned: `tests/mcp/parity/cases.jsonl` (92 cases — protocol versions, readiness gates, all error classes, batches, malformed JSON, id edge cases) runs against both the Node probe and the live native `--mcp`; divergences found and fixed (localized unknown-tool text, missing-path error, config-error prefix, baseline I/O mapping). |
| **REG-02b** | Complete the generator input/output audit, cover nonconventional generators and verify semantic drift. | `docs/generator-manifest.json` inventories 63 conventional scripts and 67 outputs, with selected direct inputs; isolated mutation/restore checks cover each output. GitHub run 47642389013 passed `slop`, including generator checks and RDK llms. Other RDK patches, dynamic/transitive inputs and semantic quality remain open; non-`gen-*` writers (`package-native.mjs`, `bench-native.mjs`) audited as outside the committed-output contract — see `docs/GENERATOR_MAP.md`. |
| **QUAL-02** | Improve mutation result classification, snapshot consistency and process cleanup; verify failures, descendants and cross-platform behavior. | Node and native reject shell exits 126/127 and POSIX 128–255 as ambiguous rather than report a kill. Mutation workspaces now write an owner file (pid, 0600) and `sweepOrphanedWorkspaces` reaps only dead-pid dirs — conservative, no live-process kills (`tests/mutation/orphans.mjs`, native SIGKILL case in `tests/native-mutation/test.mjs`, Rust mirror under `cfg(unix)`). Other statuses can still obscure failures; a temporary workspace is not a sandbox, test commands are trusted, and detached descendants/races remain. |
| **QUAL-01** | Build independently reviewed, representative positive and clean/silence corpora across rules, languages and surfaces; report false positives and misses with methodology. | `tests/quality-corpus/` now provides 166 labeled entries across all 19 L1 rules and 19 extensions with deterministic train/holdout split; `score.mjs` reports per-rule TP/FP/FN/TN — Node engine: P=93.5% R=100% FPR=7.5%, consistent across splits. Corpus found and fixed a real FN (`vend/section-divider` inside `<!-- -->`); 6 disputed FPs documented (string-literal/doc-awareness gaps, not clear bugs). Labels are author-assigned and ~72% synthetic — independent review, diff/hook surfaces and non-L1 layers remain open; counts are not production precision/FPR. The corpus is now a real gate: `score.mjs --check` fails on FN>0 or FP>8 and `build-corpus.mjs --check` detects corpus drift; both run in CI alongside `check-test-ci.mjs` (every tests/*.mjs must be workflow-referenced). |
| **PERF-01** | Measure cold-machine and end-to-end latency, including median/tail, real client startup, payloads and representative projects across supported platforms. | Windows 11 measurement (warm OS caches, spawnSync wall time, this repo as workload): Node 24.12 `scan .` median ~975ms vs native win32-x64 CI artifact (run 47965850587) ~438ms — native ~2.2x faster on full scan; `--staged` hook path Node ~363ms vs native ~444ms — native slower here, likely Git subprocess dominates. Still missing: true cold machine, Linux/macOS, real client startup/payload, p99. |
| **NATIVE-02** | Expand native fix, configuration and hook payload coverage with adversarial and differential tests; preserve safe Node fallback for unsupported inputs. | `--fix` fully ported to Rust (`crates/slop-cli/src/fix.rs`, all 9 FIXABLE_RULES) with byte-identical parity vs Node on 17 differential cases (`tests/native-fix/differential.mjs`, wired into slop.yml on both release and matrix jobs); `config.rs`/`pre_tool.rs` gained BOM/CRLF parity plus `assert_safe_regex_source` (ReDoS parity) and warn-and-ignore unknown keys; `--fix` dry-run prints Node-identical unified diffs (19 differential cases compare stdout). Safe-write gained entropy temp names, Windows metadata+bytes compare and portable open fallback; stdin-path baseline masking is file-scoped like Node. Cross-platform CI run and real-client validation remain open; unsupported inputs still fall back to Node. |
| **NATIVE-03** | Specify measurable type-graph and AST-clone scope, language resolution, diagnostics, budgets and acceptance cases; then implement or explicitly abandon the proposed features. | Deep Type Graph and AST clones are not implemented; dependency, performance and precision decisions are still required. |
| **UI-01** | Exercise the Node CDP audit against more browsers and representative pages, including dynamic layout and accessibility signals; decide native support. | Verified on Windows: Chrome 158.0.8127.107 and Edge 158.0.4370.61 headless via `--remote-debugging-port`; `--ui --render` computed real WCAG contrast ratios (e.g. 1.16–2.32:1 flagged at both 375px and 1280px viewports), rendered touch-target sizes, and lang/alt floor checks; dead CDP endpoint and unreachable page both exit 2 (fail-closed). Extended matrix on Windows (Chrome 158 + Edge 158): SPA injections before/at `load` are audited; post-`load` mutations (setTimeout>0, fetch-then-render) are a **silent-pass gap**; elements with `opacity<1` are excluded from contrast sampling; unresolved colors (`oklch`, `lab`, CSS vars) unmeasured; `--format json` verified on both browsers; hanging subresources fail closed (exit 2). Real bugs found and fixed (75beaaf): horizontal overflow compared scrollWidth against innerWidth, which expands with content — now compared against clientWidth pinned to the emulated viewport; audits hijacked the first existing tab — now run in a throwaway target over the browser-level websocket; browser-level ws endpoints were rejected; Windows test cleanup left the browser process tree alive. Still open: settle-delay decision for post-load DOM, animation sampling, Firefox/WebKit, native render decision. CSS variable cycles and excessive chains no longer crash Node. Contrast and heading-widow checks are bounded heuristics; render is not a network sandbox. |
| **PROSE-01** | Review vendored compression security and validate the update policy and broader adversarial cases. | GitHub run 47596195201 passed the 379-input Node 18/20/22 × Linux/macOS/Windows differential matrix and CLI rhythm checks. `docs/NATIVE_RHYTHM_REVIEW.md` records a preliminary upstream/advisory assessment and reproducible source comparison; it is incomplete and does not authorize feature-enabled distribution. Ongoing monitoring and complete review are still needed; finite tests do not establish universal equivalence. Native rhythm remains feature-gated. Added `zlib-drift.yml` + `check-node-zlib-drift.mjs`: weekly probe hashes vendored files against the newest same-major Node release — first run shows all 17 files identical to v22.23.5 (12 differ vs v26.14.0, expected cross-major). Drift detection is not vulnerability review; advisory assessment stays manual per `docs/NATIVE_RHYTHM_POLICY.md`. |

## Operational caveats to keep visible

- Node `--diff` accepts one commit-ish, not a range. Node `--staged` can fail
  when worktree bytes differ from the index, including partial staging or Git
  clean/line-ending filters. Rename handling may report existing moved test
  assertions as removed.
- Node diff rejects malformed UTF-8 and NUL in a forced source patch, but NUL
  outside emitted hunks, non-NUL binary content, unknown file types and races
  remain. Git and repository configuration must not be treated as trusted proof.
- Generated-file matching is only a conservative subset. Nested attributes
  withhold root exemptions, potentially causing extra findings; Git info/global
  attributes, macros and complete glob behavior are not implemented.
- Node pre-tool blocks error-severity findings, not warning-severity findings.
  The synthetic 48-case surface run measured staged TP/FN/FP/TN 22/2/3/21
  versus hook 6/18/1/23 for the selected rule; these are not real-world rates.
- Node diff-test executes trusted JS in-process without sandbox or timeout.
  Mutation/verify commands also execute with user privileges; receipts cannot
  authenticate their issuer. Mutation rejects shell exit 126/127 and, on POSIX,
  128–255 as ambiguous, including intentional test exits; other infrastructure
  failures can still be counted as kills. CDP can access network targets and is not a sandbox.
- GitHub CI exercises a locked Rust build and selected suites on Linux, Windows
  and macOS; run 47642389013 passed. Passing those suites is not evidence of
  comprehensive platform coverage, real-client interoperability or a verified
  release artifact.
- Installer, doctor and generated harness inventory share adapter declarations;
  registry consistency checks do not verify real client behavior, ownership or
  transactional installation. Claude optional events remain explicit overrides.
- Native CLI triage is recorded in `docs/NATIVE_MODE_MATRIX.md`; direct native
  rejects 27 Node-only flags, it does not automatically delegate. This closes
  the inventory decision, not the missing ports or semantic/platform parity.
- Native staged preflight compares bounded worktree snapshots to Git index
  blobs and rejects unmerged or non-regular entries, but is not atomic; it can
  reject clean-filter/partial staging and unsupported platforms. Native diff
  now shares strict revision, UTF-8/path, unmerged-index and relevant binary
  checks across scan, layers and mutation; complete Node parity is not claimed.
  Git process bounding is weaker on non-POSIX platforms; integrity preflight
  and subsequent reads are not an atomic snapshot.

- CDP render waits for the matching frame/loader `load` event, not a fixed delay;
  missing loaders, timeouts or protocol errors fail closed. Post-load SPA, font
  and animation changes are not awaited. Contrast samples cover only simple
  opaque styles and up to 50 candidate elements; widow detection covers simple
  single-text-node horizontal headings. Absence of findings is not an a11y pass.
