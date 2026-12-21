# `sst/opencode` scan evidence

## Snapshot and execution

- Repository selected: `sst/opencode`
- Canonical repository used in permalinks: `anomalyco/opencode` (the selected URL redirects there)
- Commit scanned: `b7df66701cbebc0dac5223017aa82b662e0e24e9`
- Commit date/subject: `2026-12-21T15:39:09+11:00` — perf(terminal): overlap cold Ghostty/Zig bootstrap and move owned source (#74285)
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **87.443 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **15,089 diagnostic entries** (15,971 expanded occurrences): **9,941 error / 5,064 warning / 84 info**
- Coverage: 9,856 files scanned, 8,264 skipped
- Coverage limitation: **3,856 files skipped by the scanner's 10,000-file cap**; results are a deterministic sorted prefix, not whole-repository coverage

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 9,366 |
| `vend/file-summary-header` | 3,161 |
| `vend/cross-file-ref` | 874 |
| `long-comment` | 557 |
| `vend/step-numbered` | 515 |
| `vend/obvious-comment` | 156 |
| `vend/markdown-in-comment` | 146 |
| `vend/section-divider` | 131 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `vend/step-numbered` | [`packages/ai-rs/crates/opencode-ai-bench/benches/pipeline.rs:209`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/ai-rs/crates/opencode-ai-bench/benches/pipeline.rs#L209) | <code>// 1. Protocol Stream Decoding + Folding (real cassette bodies via public Client)</code> | Numbered benchmark-section narration. |
| `vend/section-divider` | [`packages/ai-rs/crates/opencode-ai-bench/benches/pipeline.rs:208`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/ai-rs/crates/opencode-ai-bench/benches/pipeline.rs#L208) | <code>// =============================================================================</code> | Decorative banner around the same benchmark section. |
| `vend/cross-file-ref` | [`packages/cli-rs/crates/api-types/src/call.rs:4`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/cli-rs/crates/api-types/src/call.rs#L4) | <code>//! (`appendQuery`, `packages/client/src/promise/generated/client.ts:2795-2810`) and `encodeURIComponent` for a path's</code> | Exact line-range reference into a generated TypeScript client; brittle across regeneration. |
| `vend/cross-file-ref` | [`packages/cli-rs/parity/app/scenarios.test.tsx:139`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/cli-rs/parity/app/scenarios.test.tsx#L139) | <code>// The migration status poll starts 1 s after mount (src/component/migration-overlay.tsx:19). Staying open</code> | Behavior depends on a line reference in another implementation tree. |
| `vend/generic-todo` | [`packages/client/src/effect/index.ts:1`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/client/src/effect/index.ts#L1) | <code>// TODO: Keep additional network capabilities inside Schema and Protocol as the client grows; /effect must never import</code> | File starts with an architectural TODO rather than a local invariant. |
| `vend/generic-todo` | [`packages/client/src/solid/data.ts:329`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/client/src/solid/data.ts#L329) | <code>// TODO: `sequence` and SEQUENCE_HANDOFF_MS patch a rare ordering race: a</code> | Multi-line TODO describes a race patch; detailed, but still an untracked work item. |
| `changelog-marker` | [`packages/ai-rs/crates/opencode-ai/src/schema/messages.rs:471`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/ai-rs/crates/opencode-ai/src/schema/messages.rs#L471) | <code>/// Previous reasoning effort level before this change.</code> | “before this change” changelog phrasing inside a schema field comment. |
| `vend/file-summary-header` | [`.github/release/lib.sh:1`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/.github/release/lib.sh#L1) | <code># Shared helpers for the release scripts. Sourced, never executed.</code> | File-purpose header. Reporter note: unlike pure filler, the following lines state a real secret-handling constraint. |
| `long-comment` | [`.github/nix-hashes/publish.sh:2`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/.github/nix-hashes/publish.sh#L2) | <code># publish.sh &lt;hashes.json&gt;: run from a checkout of dev. Puts &lt;hashes.json&gt; on bot/nix-hashes as one commit on top of dev,</code> | Very long operational comment compressed into one line. |
| `vend/markdown-in-comment` | [`packages/ai/examples/tutorial.ts:40`](https://github.com/anomalyco/opencode/blob/b7df66701cbebc0dac5223017aa82b662e0e24e9/packages/ai/examples/tutorial.ts#L40) | <code>//   - `maxTokens`, `temperature`, `topP`, `topK`, penalties, `seed` and `stop`:</code> | Markdown list structure embedded in comments. |

## Notes

- Scan scope was truncated to the first 10,000 of 13,856 collected files in sorted order; coverage accounting records 3,856 scan-limit skips. Lexicographically later paths were not scanned.
- `sst/opencode` redirected to `anomalyco/opencode` when checked; permalinks use the canonical redirected repository.
- Many long invariant comments in this repository are technically dense rather than content-free. They are still scanner policy matches; the count should not be read as a quality score.
- `--fix --dry-run` exited 2 after 53.890 s because preflight found mixed/unsupported line endings in `packages/desktop/apps/desktop/src/shell/view/home/search.rs`. It produced no partial diff.

## Reproduce

```sh
GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/sst/opencode.git
cd opencode
git rev-parse HEAD  # must equal b7df66701cbebc0dac5223017aa82b662e0e24e9; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
