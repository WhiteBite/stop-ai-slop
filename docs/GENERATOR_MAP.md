# Generated facts: selected source map and CI inventory

The JS and Rust engines are separate implementations. Generated data and
fixture comparisons prevent certain drift; they do not establish complete
behavioral parity. This map covers core generated data, not every fixture.
The current conventional generators are `gen-*.mjs` files, presently in
`skill/scripts/` and `skill/scripts/rust/`.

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
for all 63 current conventional generators. The offline command
`node skill/scripts/check-generator-ci.mjs` enumerates tracked and untracked,
non-ignored Git paths throughout the repository, checks safe regular files and
those literal workflow steps. It requires Git and a working tree. Tests cover
nested and untracked discovery, ignored files, unsafe names, symlinks, missing,
commented and incorrect-mode steps. This remains a convention check, not a YAML
interpreter: scripts with other names or extensions and ignored files are not
discovered; it does not prove a job is reachable, enabled or executed, or verify
all input/output mapping or semantic quality. Remote CI execution is unverified.


In the wave 99 local sweep, the generated native drift flags and two Node-derived
oracle fixtures were stale. They were regenerated; the Rust directory-pattern
matcher and pure-breaker oracle test were adjusted to match the respective
fixture contracts. The four invalid/oversize persistence scenarios remain
covered by the separate persistence test rather than the pure transition oracle.
All 63 generator `--check` commands passed locally with Node 22. A later Linux
Rust 1.88 workspace test passed with an npm-distributed toolchain and GitHub tag
source patches, not locked crates.io archives. Trusted `--locked` CI remains
required before release.
