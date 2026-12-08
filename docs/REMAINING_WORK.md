# Remaining work: current open backlog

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
| **REF-03** | Audit all remaining cited research and numerical claims against pinned primary sources; record license, claim, accepted/rejected idea, implementation and test. | Selected references only have been audited; no external corpus or third-party experiment has been reproduced. |
| **SEC-01** | Review and implement a trusted-verifier receipt protocol, protected issuer, snapshot binding, challenges/replay protection and adversarial validation. | Requires independent trust policy, key custody and isolation design; v1 SHA-256 receipts are not signatures or proof of execution. |
| **SEC-03** | Audit remaining Node file/process/Git surfaces, nested attributes, bounded traversal and writer failures; test hostile inputs and races. | Optimistic snapshots and process groups are not a sandbox or atomic transaction. Native respects root precedence and fails closed on unsafe nested metadata; Windows handle-based reader tests and native smoke passed in CI, but security review is pending. Since the merge, the Windows `safe_write` snapshot path uses the bounded `stable_file` handle reader (4 MiB cap, reparse/hardlink checks) instead of an unbounded `fs::read`; the same-directory `replace` on non-Unix remains a separate optimistic implementation. Diff now has a static index/base-tree preflight, but races and system/nonstandard global attributes remain; other Git and filesystem gaps remain. |
| **SEC-02** | Design ownership, migration/uninstall and multi-file preflight/rollback for installer surfaces; exercise conflicts, interruptions, links and permission handling. | Current writes are optimistic and non-transactional; cross-platform and real-harness behavior is not established. |
| **INT-01** | Test installation, hook events, payloads, stdout/stderr, exit and fallback against actual versions of Codex, Devin, Copilot and Claude; extend to other advertised surfaces. | Registry entries and mocked adapters do not prove compatibility. Requires access to the actual clients and documented versions. |
| **REL-01** | Run artifact workflows on the intended default branch and runners; verify download, expected workflow/ref/commit attestations and negative cases. | First real dispatch on `main`: run 47965017273 exposed an aarch64 `O_NOFOLLOW` constant bug (fixed in `43a2822`); rerun 47965850587 passed all five platform builds. Downloaded `native-linux-x64`, `gh attestation verify` passed and the SLSA predicate pins repo/workflow/`refs/heads/main`/commit; a byte-tampered binary has no attestation, a wrong signer repo and a wrong source ref are both rejected. Remaining: the same download/attestation pass for the other four targets and repeated negative coverage; this does not prove release readiness. |
| **REL-02** | Decide and verify supported platforms, architectures and ABI; test install, update, removal, trusted distribution, npm and skills.sh before release. | Requires real Linux/macOS/Windows runners and release/publishing policy; do not enable native by default prematurely. |
| **MCP-01** | Validate lifecycle, version negotiation, errors, input bounds and stateful engine choice with real MCP clients; expand native/Node protocol parity. | Node/native require initialization and ready notification; tools reject unknown keys, nulls and invalid types, matching their advertised input schemas. Node `slop_scan`/`slop_harness` now return a clear `path does not exist` / `not a file or directory` error instead of a `git rev-parse` spawn failure when the path is missing (native already reported the OS error). Other parameter/schema validation remains partial. TypeScript SDK 1.32.2 smoke passed locally for both engines, but real client applications and full interoperability remain unverified. |
| **REG-02b** | Complete the generator input/output audit, cover nonconventional generators and verify semantic drift. | `docs/generator-manifest.json` inventories 63 conventional scripts and 67 outputs, with selected direct inputs; isolated mutation/restore checks cover each output. GitHub run 47642389013 passed `slop`, including generator checks and RDK llms. Other RDK patches, dynamic/transitive inputs and semantic quality remain open; see `docs/GENERATOR_MAP.md`. |
| **QUAL-02** | Improve mutation result classification, snapshot consistency and process cleanup; verify failures, descendants and cross-platform behavior. | Node and native reject shell exits 126/127 and POSIX 128–255 as ambiguous rather than report a kill. Other statuses can still obscure failures; a temporary workspace is not a sandbox, test commands are trusted, and detached descendants/races remain. |
| **QUAL-01** | Build independently reviewed, representative positive and clean/silence corpora across rules, languages and surfaces; report false positives and misses with methodology. | Existing challenge cases are synthetic and non-independent; their counts are not production precision/FPR. DetBench does not cover all rules. |
| **PERF-01** | Measure cold-machine and end-to-end latency, including median/tail, real client startup, payloads and representative projects across supported platforms. | Synthetic warm Linux process timings do not prove a cold-start target or release readiness. |
| **NATIVE-02** | Expand native fix, configuration and hook payload coverage with adversarial and differential tests; preserve safe Node fallback for unsupported inputs. | Native fix/config/hook support is intentionally limited; cross-platform and real-client validation remain open. |
| **NATIVE-03** | Specify measurable type-graph and AST-clone scope, language resolution, diagnostics, budgets and acceptance cases; then implement or explicitly abandon the proposed features. | Deep Type Graph and AST clones are not implemented; dependency, performance and precision decisions are still required. |
| **UI-01** | Exercise the Node CDP audit against more browsers and representative pages, including dynamic layout and accessibility signals; decide native support. | One local Chromium smoke is not broad compatibility. CSS variable cycles and excessive chains no longer crash Node; unresolved colors remain unmeasured. Contrast and heading-widow checks are bounded heuristics; render is not a network sandbox. |
| **PROSE-01** | Review vendored compression security and validate the update policy and broader adversarial cases. | GitHub run 47596195201 passed the 379-input Node 18/20/22 × Linux/macOS/Windows differential matrix and CLI rhythm checks. `docs/NATIVE_RHYTHM_REVIEW.md` records a preliminary upstream/advisory assessment and reproducible source comparison; it is incomplete and does not authorize feature-enabled distribution. Ongoing monitoring and complete review are still needed; finite tests do not establish universal equivalence. Native rhythm remains feature-gated. |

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
