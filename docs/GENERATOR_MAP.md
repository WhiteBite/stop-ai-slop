# Generated facts: selected source map and CI inventory

The JS and Rust engines are separate implementations. Generated data and
fixture comparisons prevent certain drift; they do not establish complete
behavioral parity. The table below highlights core generated data. The separate
[`generator-manifest.json`](generator-manifest.json) lists each of the 63 current
conventional `gen-*.mjs` scripts, its 67 committed output files and selected
direct inputs. A generator's own code is also an input. The input lists record
static imports and some direct file reads, not a complete transitive dependency
closure; they must be reviewed when the generator changes. A generated output
can itself be an input to another generator.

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

`node tests/reference-links/generator-manifest.mjs` checks manifest coverage,
existing safe paths, unique output ownership, ordinary static relative imports
and literal workflow steps. Its import matching is deliberately not a JS parser
and cannot discover dynamic imports, file reads through helpers, external
inputs or transitive dependencies. `node tests/reference-links/generator-behavior.mjs`
copies the working files into an isolated temporary Git repository. For each
manifest output it verifies that a clean `--check` is read-only, a specific
corruption is rejected, and, except for detbench, `--write` restores the original
and leaves no other copied files changed. This probes one mutation per output,
not every possible corruption, nor generated semantics or all possible writes;
temporary files, Git metadata and files outside the copy are not audited. The
workflow schedules this behavior test on Ubuntu/Node 22, but adding a workflow
step is not evidence that GitHub executed it.

Some outputs are only partly owned: `gen-docs` owns marked rule blocks and
`gen-schema` checks/updates the rule pattern and versioned `$id`, not all of
those files. `gen-detbench --write` mines an external local audit log;
`--check` instead verifies the committed corpus is normalized and entries still
fire. The behavior test restores that file itself rather than running `--write`.
Outside the naming convention, `npm run rdk:fix` runs the external `repo-aeo`
tool using `.discoverability/project.yml` and writes generated blocks in
`llms.txt` and `llms-full.txt`. Its `rdk-audit.yml` action is an audit, not a
verified reproducibility check. Cargo's `crates/slop-prose/build.rs` builds
vendored C files into ephemeral Cargo build outputs, not committed fixtures.
Neither is covered by the conventional generator behavior test.

In the wave 99 local sweep, the generated native drift flags and two Node-derived
oracle fixtures were stale. They were regenerated; the Rust directory-pattern
matcher and pure-breaker oracle test were adjusted to match the respective
fixture contracts. The four invalid/oversize persistence scenarios remain
covered by the separate persistence test rather than the pure transition oracle.
All 63 generator `--check` commands passed locally with Node 22. A later Linux
Rust 1.88 workspace test passed with an npm-distributed toolchain and GitHub tag
source patches, not locked crates.io archives. Trusted `--locked` CI remains
required before release.
