# Native CLI mode triage

This is a dispatch and exclusion inventory for the **experimental direct native
executable**, not a parity or release claim. Node (`node skill/scripts/scan.mjs`)
remains the default CLI. A user invoking the native binary directly gets no
automatic Node fallback. The table describes current decisions, not future ports.

| Surface | Direct native disposition | Node alternative / evidence |
| --- | --- | --- |
| `--diff-test`, `--old`, `--new`, `--cases` | Explicitly rejected, exit 2 | Run Node `--diff-test`; `tests/difftest/semantics.mjs` and native triage test exercise it. Node executes trusted JS without sandbox or deadline. |
| `--trend`, `--record`, `--trend-file` | Explicitly rejected, exit 2 | Run Node `--trend`; triage and `tests/aux-files/trend-history.mjs` exercise history. |
| `--report-unused-ignores` | Explicitly rejected, exit 2 | Run Node `--report-unused-ignores`; triage and self-test cover a stale directive. |
| `--ui --render`, `--cdp` | Render/CDP options explicitly rejected, exit 2; static UI and snapshots are partial native modes | Run Node `--ui --render URL` with CDP; `tests/ui/render-protocol.mjs` and the conditional real-browser smoke cover limited cases. CDP is not a network sandbox. |
| `--pre-tool`, `--stop-check`, `--prompt-guard`, `--no-receipt-required` | Standard Node flags rejected, exit 2 | Node handles these modes. Separate opt-in POSIX hook launchers use narrow framed native entry points and can delegate supported clean fallback responses to Node; crashes/uncertain side effects fail closed. See `NATIVE_PACKAGING.md`. |
| `--self-test`, `--doctor`, `--ecosystem`, `--install`, `--install-hooks`, `--install-rules`, `--epistemic` | Explicitly rejected, exit 2 | Run Node CLI. No native installer, doctor, ecosystem audit or self-test dispatch is implied; git hook installation, including the pre-commit and commit-msg hooks, is Node-only and `--ecosystem` is a Node-only diagnostic. |
| `--help`/`-h`, `--bench`, `--bench-write`, `--audit` | Explicitly rejected, exit 2 | Run Node CLI. `-V` remains a native version alias. |
| `--annotations`, `--fix-suggestions`, `--cache` | Explicitly rejected, exit 2 | Use Node for these scan options; they are not silently ignored. |
| `--arch-engine auto` or `deslop-please` | Explicitly rejected, exit 2 | Native accepts only `--arch-engine native`; use Node for other engine choices. |
| `--rhythm` | Rejected by default; optional `node-deflate` native build is experimental | Node is the default rhythm implementation; release/security/platform evaluation is still tracked under PROSE-01. |

The other Node CLI flags currently have an experimental native parser or
explicit native entry point: `--explain`, `--policy`, `--strict`, `--staged`,
`--diff`, `--fix`, `--dry-run`, `--baseline-write`, `--baseline-prune`,
`--detbench`, `--stdin-path`, `--mcp`, `--format`, `--lang`, `--version`,
`--arch`, `--integrity`, `--drift`, `--clones`, `--harness`, `--ui`,
`--before`, `--kept`, `--verify`, `--cmd`, `--verify-timeout-ms`,
`--check-receipt`, `--receipt`, `--max-age`, `--mutate`, `--test-cmd`,
`--max-mutants`, `--mutation-timeout-ms`, `--prose`, `--pr-body`,
`--commit-msg`, `--input`, `--hotspots`, `--near-clones`, `--terse`,
`--max-file-lines`, `--max-dir-entries`, `--arch-engine`, `--layers` and
`--clone-min-lines`. Parser recognition is not evidence of equivalent behavior,
all combinations, or support on every platform. Native mutation execution and
verify are POSIX-only; native fix, config, hooks, formats and analysis modes have
additional documented limitations in `V4_REMAINING.md`. Native-only internal
flags, including `--mutation-plan` and the framed hook protocol, are not Node
CLI flags and are not classified by this inventory.

`tests/native-compat/triage.mjs` compares the classification with every current
Node `KNOWN_FLAGS` entry, checks that each of the 27 Node-only flags fails with
exit 2 and no stdout even beside `--version`, and exercises the Node help,
diff-test, unused-ignore and trend alternatives. It does not prove semantic
parity, real client integration or that all argument combinations are safe.
Linux x86-64 with Node 18/20/22 and an offline, third-party Rust build was tested;
external CI, macOS, Windows and a trusted `--locked` build remain unverified.
