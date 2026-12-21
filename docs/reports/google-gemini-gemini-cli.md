<!-- stop-ai-slop-ignore-file prose/doc-shape -- evidence reports: colon-scaffold bullet structure is deliberate scan-data presentation, not authored prose -->
# `google-gemini/gemini-cli` scan evidence

## Snapshot and execution

- Repository selected: `google-gemini/gemini-cli`
- Commit scanned: `84cf74b131c2fce9c57d6f7aa7fff2602149b146`
- Commit date/subject: `2026-12-18T22:17:39Z` — fix(sandbox): apply folder trust to project sandbox files and adjust launch defaults (#30917)
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **56.542 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **4,385 diagnostic entries** (5,004 expanded occurrences): **2,043 error / 2,067 warning / 275 info**
- Coverage: 2,771 files scanned, 316 skipped

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 1,962 |
| `vend/obvious-comment` | 993 |
| `vend/step-numbered` | 796 |
| `vend/markdown-in-comment` | 107 |
| `test/snapshot-only` | 98 |
| `vend/generic-todo` | 64 |
| `long-comment` | 64 |
| `test/fixed-sleep` | 58 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `vend/section-divider` | [`eslint.config.js:22`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/eslint.config.js#L22) | <code>// --- ---</code> | Pure decorative separator. |
| `vend/step-numbered` | [`.gemini/skills/ci/scripts/ci.mjs:106`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/.gemini/skills/ci/scripts/ci.mjs#L106) | <code>// 1. Get runs directly associated with the branch</code> | Numbered procedural narration inside an automation script. |
| `changelog-marker` | [`packages/cli/src/ui/hooks/useGeminiStream.ts:1277`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/cli/src/ui/hooks/useGeminiStream.ts#L1277) | <code>// multiple times per-second (as streaming occurs). Prior to this change you'd</code> | Changelog-style contrast: “Prior to this change”. |
| `vend/obvious-comment` | [`.gemini/skills/pr-address-comments/scripts/fetch-pr-info.js:107`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/.gemini/skills/pr-address-comments/scripts/fetch-pr-info.js#L107) | <code>// Print Review Summaries First</code> | Restates the loop immediately below. |
| `vend/generic-todo` | [`integration-tests/context-compress-interactive.test.ts:63`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/integration-tests/context-compress-interactive.test.ts#L63) | <code>// TODO: Context compression is broken and doesn't include the system</code> | TODO records broken behavior without an owner or ticket reference. |
| `long-comment` | [`integration-tests/hooks-system.test.ts:1460`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/integration-tests/hooks-system.test.ts#L1460) | <code>// If I'm adding a new test, I might need to generate new fake responses or expect the context to be sent to the model (verify API logs).</code> | First-person maintenance note; the line exceeds the long-comment threshold. |
| `vend/markdown-in-comment` | [`evals/test-helper.ts:34`](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/evals/test-helper.ts#L34) | <code>// - ALWAYS_PASSES - Means that the test is expected to pass 100% of the time. These</code> | Bulleted markdown documentation embedded in line comments. |

## Notes

- No scan-limit truncation.
- The stderr stream included test-extraction warnings for 16 runner-collected test files and uncertain TSX constructs; comment-rule locations are unaffected, but test-rule coverage is incomplete.

## Reproduce

```sh
git clone --depth 1 https://github.com/google-gemini/gemini-cli.git
cd gemini-cli
git rev-parse HEAD  # must equal 84cf74b131c2fce9c57d6f7aa7fff2602149b146; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
