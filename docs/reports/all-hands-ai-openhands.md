<!-- stop-ai-slop-ignore-file prose/doc-shape -- evidence reports: colon-scaffold bullet structure is deliberate scan-data presentation, not authored prose -->
# `All-Hands-AI/OpenHands` scan evidence

## Snapshot and execution

- Repository selected: `All-Hands-AI/OpenHands`
- Canonical repository used in permalinks: `OpenHands/OpenHands` (the selected URL redirects there)
- Commit scanned: `e0e833d08c8694f62eed11fe80cf8715852c5023`
- Commit date/subject: `2026-12-20T18:00:28-06:00` — chore(deps): bump downshift from 9.5.3 to 9.6.0 (#20937)
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **44.826 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **3,805 diagnostic entries** (3,955 expanded occurrences): **3,076 error / 641 warning / 88 info**
- Coverage: 2,986 files scanned, 202 skipped

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 3,027 |
| `vend/obvious-comment` | 395 |
| `vend/step-numbered` | 73 |
| `vend/file-summary-header` | 62 |
| `vend/markdown-in-comment` | 61 |
| `test/fixed-sleep` | 49 |
| `vend/section-divider` | 40 |
| `long-comment` | 36 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `vend/ai-plan-narration` | [`src/components/conversation-events/chat/event-message-components/session-activity.tsx:53`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/src/components/conversation-events/chat/event-message-components/session-activity.tsx#L53) | <code>// The user asked for a workspace in a running sandbox and there was none.</code> | Contested match: in an agent product “the user” is domain terminology; this may be a valid concise state constraint rather than prompt leakage. |
| `vend/ai-plan-narration` | [`src/components/features/onboarding/steps/say-hello-step.tsx:58`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/src/components/features/onboarding/steps/say-hello-step.tsx#L58) | <code>// conversation starts with no workspace, per the spec.</code> | Spec-process reference; useful only if the external spec is identifiable, otherwise not self-contained. |
| `vend/step-numbered` | [`.agents/skills/verify-openhands/scripts/control-openhands.mjs:665`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/.agents/skills/verify-openhands/scripts/control-openhands.mjs#L665) | <code>// 1. Build the exact checkout (or reuse a build stamped with this revision).</code> | Numbered operational procedure embedded in implementation. |
| `vend/obvious-comment` | [`.openhands/setup.sh:14`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/.openhands/setup.sh#L14) | <code># Add uv to PATH for the rest of this script</code> | Restates the following `export PATH` line. |
| `vend/file-summary-header` | [`.agents/skills/verify-openhands/scripts/control-openhands.test.mjs:1`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/.agents/skills/verify-openhands/scripts/control-openhands.test.mjs#L1) | <code>// Fast checks for control-openhands that need no browser or running stack.</code> | File-purpose header before the test module. |
| `vend/section-divider` | [`.agents/skills/verify-openhands/scripts/control-openhands.mjs:83`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/.agents/skills/verify-openhands/scripts/control-openhands.mjs#L83) | <code>// ---------------------------------------------------------------------------</code> | Banner divider plus multi-line output-helper documentation. |
| `vend/cross-file-ref` | [`__tests__/hooks/use-auto-refresh-files-on-edit.test.tsx:408`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/__tests__/hooks/use-auto-refresh-files-on-edit.test.tsx#L408) | <code>// `Set&lt;string &#124; number&gt;` defensively (use-event-store.ts:52) and</code> | Exact line reference to `use-event-store.ts` is brittle. |
| `vend/generic-todo` | [`src/api/agent-server-adapter.ts:429`](https://github.com/OpenHands/OpenHands/blob/e0e833d08c8694f62eed11fe80cf8715852c5023/src/api/agent-server-adapter.ts#L429) | <code>// TODO(i18n): extract "Conversation" once we add CONVERSATION$DEFAULT_TITLE</code> | TODO with some context, but no owner or tracker reference. |

## Notes

- No scan-limit truncation; 160 non-code files, 41 generated files, and 1 binary file were skipped.
- `All-Hands-AI/OpenHands` redirected to `OpenHands/OpenHands` when checked; permalinks use the canonical redirected repository.

## Reproduce

```sh
git clone --depth 1 https://github.com/All-Hands-AI/OpenHands.git
cd OpenHands
git rev-parse HEAD  # must equal e0e833d08c8694f62eed11fe80cf8715852c5023; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
