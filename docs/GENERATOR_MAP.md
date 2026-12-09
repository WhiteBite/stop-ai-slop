# Generated facts: selected source map and CI inventory

The JS and Rust engines are separate implementations. Generated data and
fixture comparisons prevent certain drift; they do not establish complete
behavioral parity. The table below highlights core generated data. The separate
[`generator-manifest.json`](generator-manifest.json) lists each of the 65 current
conventional `gen-*.mjs` scripts, its 69 committed output files and selected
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
| `skill/scripts/src/layers/meta/checks.mjs` | `skill/scripts/rust/gen-meta-fixtures.mjs` | `tests/oracle/v2-meta.json` |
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
all input/output mapping or semantic quality. The arena branch was merged into
`main` (history rewritten to drop agent trailers) and `slop` runs on `main` are
green, including the literal generator `--check` steps.

`node tests/reference-links/generator-manifest.mjs` checks manifest coverage,
existing safe paths, unique output ownership, ordinary static relative imports
(including side-effect imports) and literal workflow steps. It also resolves
literal file reads in each generator script — `new URL(..., import.meta.url)`
paths and `readFileSync`/`readFile`/`openSync`/`createReadStream`/`existsSync`/
`readdirSync`/`statSync`/`lstatSync`/`readAuxText` calls whose first argument is
a string literal, a `const` string, or `join`/`resolve` over a script-relative
base — and requires each resolved repo path to be a declared input or output.
Its matching is deliberately not a JS parser: it cannot discover dynamic
imports, computed paths, file reads through helpers or inside imported modules,
external inputs or transitive dependencies. `node
tests/reference-links/generator-input-audit.mjs` is a report-only companion that
prints, per generator, the full transitive static-import closure and the
undeclared literal reads found in the script and its reachable modules; at the
time of writing 56 of 63 generators have undeclared closure modules (about 1.5k
in total, almost all code modules rather than data files) and four generators
import `gen-oracle.mjs`, whose mode-guarded `--check`/`--diff-bin` path reads
`tests/oracle/v2-oracle.json` without declaring it. `node tests/reference-links/generator-behavior.mjs`
copies the working files into an isolated temporary Git repository. For each
manifest output it verifies that a clean `--check` is read-only, a specific
corruption is rejected, and, except for detbench, `--write` restores the original
and leaves no other copied files changed. This probes one mutation per output,
not every possible corruption, nor generated semantics or all possible writes;
temporary files, Git metadata and files outside the copy are not audited. The
workflow schedules this behavior test on Ubuntu/Node 22, but adding a workflow
step is not evidence that GitHub executed it.

Generated artifacts embed no hash or version of their JS source — Rust and JSON
outputs carry only a `Generated by ...; do not edit.` header. Stale regeneration
is therefore detected solely by `--check` byte-equality against freshly
generated content, which CI runs for all 63 conventional generators. Node↔Rust
semantic drift is covered separately: `node skill/scripts/gen-oracle.mjs
--diff-bin target/release/stop-ai-slop` replays the Node oracle against the
built Rust binary in CI, and Rust `*_oracle` tests under `crates/*/tests/`
replay the committed `tests/oracle/` fixtures. Both compare behavior, not data
provenance: a generated data file that is byte-current can still diverge
semantically from the JS implementation wherever no oracle case exercises it.

Some outputs are only partly owned: `gen-docs` owns marked rule blocks and
`gen-schema` checks/updates the rule pattern and versioned `$id`, not all of
those files. `gen-detbench --write` mines an external local audit log;
`--check` instead verifies the committed corpus is normalized and entries still
fire. The behavior test restores that file itself rather than running `--write`.
Outside the naming convention, the pinned `repo-aeo` 1.0.0 tool's
`llms.generate` patch uses `.discoverability/project.yml`, `package.json` and
`README.md` to maintain marked blocks in `llms.txt` and `llms-full.txt`.
Correction: `npm run rdk:fix` is a dry-run preview by default, not a write.
After `npm install --ignore-scripts`, `npm run rdk:llms:write` applies only the
`llms.generate` patch. `llms-full.txt` was stale and was regenerated locally.

To check it without changing the working tree, run
`npm ci --prefix tests/rdk --ignore-scripts` and
`node tests/rdk/check-llms.mjs`. The separate lockfile pins the npm tarball and
integrity for this test; the root dependency is pinned to the same version.
The check copies the three inputs and two outputs into a temporary directory,
refuses missing/duplicate markers and invalid config, runs the actual pinned
patch there, compares the results and verifies hand-written text is preserved.
It requires an explicit issues link from config or package metadata, avoiding
Git-remote-dependent fallback in this minimal copy. `node tests/rdk/test.mjs`
exercises source/output drift, marker corruption and version mismatches. The
workflow schedules both checks on Ubuntu/Node 22; the RDK generated-block job
passed in GitHub `slop` run 47590561829 on commit `0944330`. This checks only
the llms patch, not all other `rdk fix` patch groups, semantic
accuracy of README claims, tool provenance, or the external `rdk-audit.yml`
action. Cargo's `crates/slop-prose/build.rs` builds vendored C files into
ephemeral Cargo build outputs, not committed fixtures. Neither is covered by
the conventional generator behavior test. Other non-`gen-*` writers exist but
are outside the committed-output contract: `skill/scripts/rust/package-native.mjs`
emits release artifact manifests into the package output directory and
`skill/scripts/rust/bench-native.mjs` writes only into a temporary benchmark
workspace; neither is a `--check` generator and neither output is committed.

In the wave 99 local sweep, the generated native drift flags and two Node-derived
oracle fixtures were stale. They were regenerated; the Rust directory-pattern
matcher and pure-breaker oracle test were adjusted to match the respective
fixture contracts. The four invalid/oversize persistence scenarios remain
covered by the separate persistence test rather than the pure transition oracle.
All 63 generator `--check` commands passed locally with Node 22. A later Linux
Rust 1.88 workspace test passed with an npm-distributed toolchain and GitHub tag
source patches, not locked crates.io archives. Trusted `--locked` CI remains
required before release.
