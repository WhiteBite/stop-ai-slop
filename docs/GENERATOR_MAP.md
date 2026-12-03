# Generated facts: selected source map and CI inventory

The JS and Rust engines are separate implementations. Generated data and
fixture comparisons prevent certain drift; they do not establish complete
behavioral parity. This map covers core generated data, not every fixture.
The authoritative scripts are the `gen-*.mjs` files in `skill/scripts/` and
`skill/scripts/rust/`.

| JS source | Generator | Rust data / fixture |
| --- | --- | --- |
| `skill/scripts/src/rules.mjs` | `skill/scripts/gen-rust-rules.mjs` | `crates/slop-core/src/rules.rs` |
| `skill/scripts/src/rules.mjs`, `skill/scripts/messages.mjs`, `skill/scripts/src/runtime/harness-rules.mjs` | `skill/scripts/rust/gen-format-rules.mjs` | `crates/slop-format/src/metadata.rs` |
| `skill/scripts/src/profiles.mjs`, `skill/scripts/src/runtime/classify.mjs` | `skill/scripts/rust/gen-profiles.mjs` | `crates/slop-core/src/profile_data.rs`, `tests/oracle/v2-profiles.tsv` |
| `skill/scripts/src/gate/mcp.mjs` | `skill/scripts/rust/gen-mcp-protocol-data.mjs` | `crates/slop-cli/src/mcp_protocol_data.json` |
| `skill/scripts/src/layers/ui/checks.mjs`, `snapshot.mjs`, `tokens.mjs` | `skill/scripts/rust/gen-ui-patterns.mjs` | `crates/slop-ui/src/patterns.rs` |
| `skill/scripts/src/clone/checks.mjs` | `skill/scripts/rust/gen-clone-data.mjs` | `crates/slop-clone/src/data.rs` |
| `skill/scripts/src/runtime/cli.mjs` | `skill/scripts/rust/gen-drift-flags.mjs` | `crates/slop-drift/src/flags.rs` |
| `skill/scripts/src/layers/verify/mutate.mjs` | `skill/scripts/rust/gen-mutation-data.mjs` | `crates/slop-cli/src/mutation_data.json` |
| `skill/scripts/src/layers/epistemic/checks.mjs` | `skill/scripts/rust/gen-prompt-guard-data.mjs`, `gen-stop-guard-data.mjs` | `crates/slop-cli/src/prompt_guard_data.rs`, `stop_guard_data.rs` |

`.github/workflows/slop.yml` contains a literal `node <script> --check` step
for every current generator in those two directories. The offline command
`node skill/scripts/check-generator-ci.mjs` enumerates matching filenames and
checks those literal steps exist; `node tests/reference-links/generator-ci.mjs`
tests missing, commented-out and incorrect-mode steps. This is a convention
check, not a YAML interpreter: it does not prove a job is reachable, enabled,
actually executed, or that a new generator outside these directories/naming
conventions is included. Nor does it verify source/output mapping or semantic
quality. Remote CI execution remains unverified until an actual run succeeds.
