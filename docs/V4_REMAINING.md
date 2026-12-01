# v4.0: remaining work

Status of the working branch, not a release declaration. The supported npm/skill
entrypoint is still Node (`skill/scripts/scan.mjs`); the Rust executable is an
experimental candidate. The last selective native differential oracle passed
51/51 cases: four drift cases were not tested. This is not a completion
percentage or proof of full parity.

## harness-kit integration

`skill/scripts/vendor/harness-kit/` already vendors `@whitebite/harness-kit`
1.10.5, including its registry, manifest and lock. The vendored manifest matches
the upstream v1.10.5 manifest. It is shipped inside `skill/`; it is deliberately
not an npm runtime dependency. `skill/scripts/src/ops/install.mjs` uses the kit
for registry paths, hook merging, atomic writes and marker blocks; `doctor.mjs`
uses its install checks. The self-test checks vendored hashes. The skill-copy
smoke test checks that a copied skill can install a Codex hook, preserve a
foreign hook and re-run idempotently.

A registry entry is not the same as a tested end-to-end integration. Currently
`--install-hooks` writes Codex, Devin and Copilot hook files and prints Gemini
and Qwen snippets. Other surfaces have their own plugin, rules, MCP, skill or
manual flows. Coverage must be established per harness and per surface.

| Work | Current state | Completion criterion |
| --- | --- | --- |
| Inventory harness support | Registry has 29 rows; some are experimental or only support certain surfaces | Matrix of actual supported versions, install modes, hook events, skills, rules and MCP; mark unsupported/experimental explicitly |
| harness-kit upgrade | Vendored v1.10.5; upstream v2.0.0 is a published major release | Pin a released tag and hashes, review breaking API/registry changes, migrate callers and pass installer goldens on all platforms |
| Hook coexistence and ownership | Existing merges and hash checks; installer still uses command-substring ownership for some hooks | Do not remove other tools' entries; test install, upgrade, uninstall, modified entries, conflicts, malformed configs, symlinks and rollback |
| Harness coverage | Hooks are not automatically installed for every registry row | Implement adapters only for verified surfaces, document print-only/manual fallbacks and test with real harness versions where available |
| Skill delivery | Copied skill and local installation have smoke tests | Test npm and `skills.sh` installation plus harness-kit registry/installer from the installed artifact on all supported platforms |
| Rust/harness-kit boundary | Node installer uses vendored JS; Rust hooks/MCP are incomplete | Choose and test a shared registry/lock consumer for Rust; do not fork config facts or introduce network calls into hot paths |

## Rust and release work

| Work | Current state | Completion criterion |
| --- | --- | --- |
| Core scanner, L1 and formats | Partial native port; differential L1/integrity CLI checks pass | Full Node parity, config, traversal, suppression, baseline, diff, generated files, encoding, exits and text/JSON/SARIF/agent outputs |
| Integrity | File and diff checks partially ported | Complete rules and adversarial/diff/config parity, including tampering and suppression cases |
| Drift | Manifest parsing, discovery and import checks have component fixtures; native `--drift` is not connected | Unresolved imports, dependencies, local resolution and doc references/anchors/flags, parity for all four drift oracle cases and adversarial tests |
| Architecture | Experimental native graph, cycles, layers, limits, capabilities and hotspots | Full parity and config, paths, diff, generated filtering, formats and performance; explicitly support or reject external engines |
| Clones | Native exact and near-clone checks | Complete parity and adversarial checks; AST Type-2/Type-3 clone work remains separate |
| UI | Static native checks and colors | Native snapshot comparison (`--before`/`--kept`), browser/CDP where supported, config/error parity and end-to-end tests |
| Prose | Native checks without rhythm | Rhythm, configuration, diff/PR text and output parity; preserve protected terms and meaning |
| Deep Type Graph | Not implemented in Rust | `tree-sitter`/resolver integration and `type-tangle`, `field-leak`, `shallow-module`/wrapper checks for planned languages, with accuracy tests |
| Unified harness and other modes | Node has `--harness` and additional layers; native CLI does not implement all modes | Port/integrate combined harness, verification/receipts, mutation and diff-test, stop/prompt guards and other promised modes or explicitly defer them |
| Fix and write-time hooks | Node remains the supported implementation | Native `--fix`, `--pre-tool`/post-tool, circuit breaker and payload dialects; safe encoding, exit semantics and security parity |
| MCP | Node has stdio MCP; native MCP missing | Native protocol/tool compatibility across supported versions and harness clients; lifecycle and error tests |
| Config and install behavior | Native handles a subset; unsupported options fail closed | Complete configuration and installation/doctor parity or document and test deliberate differences |
| Golden oracle | 51/51 selected native cases; 4 drift cases excluded | Full 55/55 against the actual Rust executable, plus broader differential matrices; not Node-vs-Node |
| Detection and false positives | Node detbench 181/181; Rust parity incomplete | Native detbench, silence/false-positive and mutation gates, security regression suite |
| Performance | Warm timings only; target is unverified | Measure real cold starts and end-to-end hook latency, meet `<10 ms` target under stated conditions; benchmark 2,000-file repository |
| Platform binaries and fallback | No native distribution/launcher yet | Build, sign/verify and publish supported platform artifacts; Node fallback when absent/unsupported, no network in hooks |
| Cross-platform and release | Rust tests/smokes configured in CI; no v4.0 release | Pass Linux/macOS/Windows CI, npm and skill installation, Action/PR-triage, upgrade/uninstall, docs and release checks before tagging |

Ordering: finish drift and parity first, then hook/MCP and harness-kit integration,
then deep graph, packaging/performance and end-to-end release gates. Some work
can proceed in parallel. Estimates require scoping the harness matrix and
benchmarking; no delivery date is committed.
