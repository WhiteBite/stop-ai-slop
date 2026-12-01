# v4.0: remaining work

Status of the working branch, not a release declaration. The supported npm/skill
entrypoint is still Node (`skill/scripts/scan.mjs`); the Rust executable is an
experimental candidate. The native differential oracle passed all 55 cases.
This is not a completion percentage or proof of full parity.

## harness-kit integration

`skill/scripts/vendor/harness-kit/` already vendors `@whitebite/harness-kit`
2.0.0, including its registry, manifest and lock. The vendored manifest matches
the upstream v2.0.0 tag manifest. It is shipped inside `skill/`; it is deliberately
not an npm runtime dependency. `skill/scripts/src/ops/install.mjs` uses the kit
for registry paths, hook merging, atomic writes and marker blocks; `doctor.mjs`
uses its install checks. The self-test verifies vendored hashes and lock
consistency. Skill-copy and offline npm-install tests exercise hook installation;
12 installed files match the v1.10.5 baseline after the upgrade.

A registry entry is not the same as a tested end-to-end integration. Currently
`--install-hooks` writes Codex, Devin and Copilot hook files and prints Gemini
and Qwen snippets. Other surfaces have their own plugin, rules, MCP, skill or
manual flows. Coverage must be established per harness and per surface.

| Work | Current state | Completion criterion |
| --- | --- | --- |
| Inventory harness support | Inventory maps all 29 registry rows to known installer surfaces; doctor has read-only stale/invalid-config tests across four hook surfaces; product-version compatibility is unverified | Validate install modes, hook events, skills, rules and MCP against real harness versions |
| harness-kit upgrade | Vendored v2.0.0, tag manifest verified, 12 installer outputs match v1.10.5 on Linux; cross-platform CI pending | Confirm platform CI and real harness integration; maintain pinned vendor and goldens for later upgrades |
| Hook coexistence and ownership | Merges use current scanner and legacy path heuristics; representative foreign commands are tested | Replace heuristics with explicit ownership and migration; test uninstall, modified entries, conflicts, symlinks and rollback |
| Harness coverage | Hooks are not automatically installed for every registry row | Implement adapters only for verified surfaces, document print-only/manual fallbacks and test with real harness versions where available |
| Skill delivery | Copied skill and offline npm installation have smoke tests | Validate `skills.sh` and installed-artifact tests on all supported platforms |
| Rust/harness-kit boundary | Node installer and agent-hook doctor use vendored JS; Rust hooks/MCP are incomplete | Choose and test a shared registry/lock consumer for Rust; do not fork config facts or introduce network calls into hot paths |

## Rust and release work

| Work | Current state | Completion criterion |
| --- | --- | --- |
| Core scanner, L1 and formats | Partial native port; differential L1/integrity CLI checks pass | Full Node parity, config, traversal, suppression, baseline, diff, generated files, encoding, exits and text/JSON/SARIF/agent outputs |
| Integrity | File and diff checks partially ported | Complete rules and adversarial/diff/config parity, including tampering and suppression cases |
| Drift | Native `--drift` covers imports and doc references; fixtures and four drift oracle cases pass | Broaden adversarial and cross-platform tests; address documented Node builtin and malformed-tsconfig differences |
| Architecture | Experimental native graph, cycles, layers, limits, capabilities and hotspots | Full parity and config, paths, diff, generated filtering, formats and performance; explicitly support or reject external engines |
| Clones | Native exact and near-clone checks | Complete parity and adversarial checks; AST Type-2/Type-3 clone work remains separate |
| UI | Static native checks and colors | Native snapshot comparison (`--before`/`--kept`), browser/CDP where supported, config/error parity and end-to-end tests |
| Prose | Native non-rhythm checks; experimental rhythm components use injected compression lengths and match Node-derived fixtures; native CLI still rejects rhythm | Provide Node-compatible compression and prove fixture/CLI parity, including adversarial Unicode, thresholds and protected terms |
| Deep Type Graph | Not implemented in Rust | `tree-sitter`/resolver integration and `type-tangle`, `field-leak`, `shallow-module`/wrapper checks for planned languages, with accuracy tests |
| Unified harness and other modes | Node has `--harness` and additional layers; native CLI does not implement all modes | Port/integrate combined harness, verification/receipts, mutation and diff-test, stop/prompt guards and other promised modes or explicitly defer them |
| Fix and write-time hooks | Node remains the supported implementation | Native `--fix`, `--pre-tool`/post-tool, circuit breaker and payload dialects; safe encoding, exit semantics and security parity |
| MCP | Node has stdio MCP; native MCP missing | Native protocol/tool compatibility across supported versions and harness clients; lifecycle and error tests |
| Config and install behavior | Native handles a subset; unsupported options fail closed | Complete configuration and installation/doctor parity or document and test deliberate differences |
| Golden oracle | 55/55 against the actual Rust executable | Keep CI green and broaden differential matrices beyond the oracle |
| Detection and false positives | Node detbench 181/181; Rust parity incomplete | Native detbench, silence/false-positive and mutation gates, security regression suite |
| Performance | Warm timings only; target is unverified | Measure real cold starts and end-to-end hook latency, meet `<10 ms` target under stated conditions; benchmark 2,000-file repository |
| Platform binaries and fallback | No native distribution/launcher yet | Build, sign/verify and publish supported platform artifacts; Node fallback when absent/unsupported, no network in hooks |
| Cross-platform and release | Rust tests/smokes configured in CI; no v4.0 release | Pass Linux/macOS/Windows CI, npm and skill installation, Action/PR-triage, upgrade/uninstall, docs and release checks before tagging |

### Rhythm compression blocker

The experimental `slop-prose::rhythm` components exercise cadence, MATTR and
paragraph symmetry using Node-recorded compressed lengths; they are not wired
to the CLI. `--rhythm` and `proseRhythm: true` remain fail-closed. Passing the
fixture suite is not proof of general parity, and the injected compressor must
return an error when it cannot meet the compatibility contract.

On Linux with Node 22.22.3 (`zlib` version `1.3.1-e00f703`), trial raw-DEFLATE
implementations produced different compressed lengths from Node: zlib-rs 0.6.9
on 109 of 200 mixed test inputs, and flate2 1.1.11 with statically built stock
zlib 1.3.1 (libz-sys 1.1.24) on 158 of 300. These exploratory samples differ;
counts are not a comparative benchmark. Exact output depends on Node's zlib build
and can change across Node versions. Before enabling native rhythm, establish a
supported Node/version contract and test the actual compression provider across
platforms and inputs near the 0.36 cutoff; do not substitute an approximate
compressor or assume a stock zlib version is equivalent.

Ordering: finish drift and parity first, then hook/MCP and harness-kit integration,
then deep graph, packaging/performance and end-to-end release gates. Some work
can proceed in parallel. Estimates require scoping the harness matrix and
benchmarking; no delivery date is committed.
