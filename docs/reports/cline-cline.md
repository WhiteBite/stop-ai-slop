# `cline/cline` scan evidence

## Snapshot and execution

- Repository selected: `cline/cline`
- Commit scanned: `9989d14323e87ca176c90916100e9437751b9129`
- Commit date/subject: `2026-12-16T11:26:01-08:00` — chore(vscode): release v4.1.30
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **49.253 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **5,665 diagnostic entries** (6,630 expanded occurrences): **3,584 error / 1,665 warning / 416 info**
- Coverage: 4,128 files scanned, 458 skipped

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 3,485 |
| `vend/obvious-comment` | 1,124 |
| `test/no-assertion` | 280 |
| `vend/markdown-in-comment` | 140 |
| `vend/step-numbered` | 132 |
| `vend/section-divider` | 112 |
| `vend/file-summary-header` | 101 |
| `long-comment` | 77 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `vend/ai-plan-narration` | [`apps/vscode/src/sdk/sdk-compaction-coordinator.ts:98`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/sdk/sdk-compaction-coordinator.ts#L98) | <code>// the user asked to compact. Use the current host either way.</code> | Likely false positive/domain language: “the user” is the end user requesting compaction at runtime, not necessarily an authoring prompt. |
| `vend/ai-plan-narration` | [`sdk/packages/core/src/extensions/agent-plugin/loader.ts:344`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/extensions/agent-plugin/loader.ts#L344) | <code>// namespace. Per the spec, leave every value wholly unvalidated.</code> | Contested match: protocol implementation comments can legitimately reference a spec; not inherently process debris. |
| `vend/step-numbered` | [`apps/cli/script/publish-npm.ts:266`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cli/script/publish-npm.ts#L266) | <code>// Step 1: Publish platform-specific packages (in parallel)</code> | Step-numbered release-script narration. |
| `vend/obvious-comment` | [`.claude/hooks/claude-code-for-web-setup.sh:14`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/.claude/hooks/claude-code-for-web-setup.sh#L14) | <code># Install latest gh CLI tool</code> | Restates the following install commands. |
| `vend/file-summary-header` | [`apps/cli/src/cli.tuistory.e2e.test.ts:1`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cli/src/cli.tuistory.e2e.test.ts#L1) | <code>// ---------------------------------------------------------------------------</code> | Multi-line file-purpose header before the test file. |
| `vend/section-divider` | [`apps/cli/src/acp/permissions.ts:11`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cli/src/acp/permissions.ts#L11) | <code>// ---------------------------------------------------------------------------</code> | Banner divider around a small constant block. |
| `vend/cross-file-ref` | [`sdk/packages/core/src/runtime/orchestration/runtime-event-adapter.test.ts:299`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/runtime/orchestration/runtime-event-adapter.test.ts#L299) | <code>// (shared/agents/types.ts:87). The adapter preserves the legacy</code> | Exact path-and-line references are brittle across refactors. |
| `vend/generic-todo` | [`apps/cli/src/commands/program.ts:98`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cli/src/commands/program.ts#L98) | <code>// TODO: Refactor teams to resume session without team name</code> | Unscoped TODO without owner, ticket, or externally visible constraint. |

## Notes

- No scan-limit truncation; 451 non-code files, 6 generated files, and 1 oversize file were skipped.
- `--fix --dry-run` exited 2 after 46.888 s. Preflight refused `sdk/packages/core/src/services/storage/provider-settings-manager.test.ts` as binary; the file does contain NUL bytes, so the classification is correct, but the all-or-nothing preflight produced no partial diff.

## Reproduce

```sh
GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/cline/cline.git
cd cline
git rev-parse HEAD  # must equal 9989d14323e87ca176c90916100e9437751b9129; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
