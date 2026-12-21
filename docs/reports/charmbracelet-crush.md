<!-- stop-ai-slop-ignore-file prose/doc-shape -- evidence reports: colon-scaffold bullet structure is deliberate scan-data presentation, not authored prose -->
# `charmbracelet/crush` scan evidence

## Snapshot and execution

- Repository selected: `charmbracelet/crush`
- Commit scanned: `6b6bdf829a8b287ba78b0b4fc7cc80c72f933583`
- Commit date/subject: `2026-12-19T07:52:33-07:00` — fix(ui): load the sessions list without blocking (#4799)
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **6.710 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **3,362 diagnostic entries** (3,455 expanded occurrences): **2,189 error / 1,171 warning / 2 info**
- Coverage: 1,603 files scanned, 421 skipped

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 2,153 |
| `vend/obvious-comment` | 942 |
| `vend/markdown-in-comment` | 90 |
| `vend/file-summary-header` | 62 |
| `vend/step-numbered` | 30 |
| `long-comment` | 30 |
| `vend/generic-todo` | 20 |
| `vend/section-divider` | 10 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `vend/ai-plan-narration` | [`internal/config/load_test.go:2456`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/config/load_test.go#L2456) | <code>// Verify env var takes precedence (as per requirements)</code> | “as per requirements” process narration in a test. |
| `changelog-marker` | [`internal/client/proto_test.go:96`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/client/proto_test.go#L96) | <code>// It used to retry reading the dead body every 2s forever.</code> | “It used to…” historical behavior belongs in commit/test metadata rather than a code comment under this policy. |
| `vend/step-numbered` | [`internal/agent/agent.go:3353`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/agent/agent.go#L3353) | <code>//  1. Replace the media in the tool result with a text placeholder</code> | Numbered workaround procedure. |
| `vend/obvious-comment` | [`internal/agent/channel_test.go:87`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/agent/channel_test.go#L87) | <code>// A channel-originated turn binds the session to its channel.</code> | Restates the next synchronization call and assertion intent. |
| `vend/section-divider` | [`internal/ui/chat/agent.go:18`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/ui/chat/agent.go#L18) | <code>// -----------------------------------------------------------------------------</code> | Decorative section banner. |
| `vend/file-summary-header` | [`.goreleaser.yml:1`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/.goreleaser.yml#L1) | <code># yaml-language-server: $schema=https://goreleaser.com/static/schema-pro.json</code> | Likely false positive: functional schema/editor directives, not a prose file summary. |
| `vend/generic-todo` | [`internal/agent/coordinator.go:869`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/agent/coordinator.go#L869) | <code>// TODO: Abstract this in Fantasy somehow?</code> | Adjacent open-ended TODO questions without owner or ticket. |
| `vend/cross-file-ref` | [`internal/config/load_test.go:2613`](https://github.com/charmbracelet/crush/blob/6b6bdf829a8b287ba78b0b4fc7cc80c72f933583/internal/config/load_test.go#L2613) | <code>// `v == "" &#124;&#124; err != nil` skip path at load.go:331 still drops the</code> | Exact line references to implementation and test files are brittle. |

## Notes

- No scan-limit truncation; 395 non-code files and 26 generated files were skipped.
- Go package documentation is idiomatic and often valuable. Some `vend/file-summary-header` and `multi-line-comment` hits in package comments are therefore policy matches rather than clear defects.

## Reproduce

```sh
git clone --depth 1 https://github.com/charmbracelet/crush.git
cd crush
git rev-parse HEAD  # must equal 6b6bdf829a8b287ba78b0b4fc7cc80c72f933583; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
