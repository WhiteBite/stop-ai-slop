# `browser-use/browser-use` scan evidence

## Snapshot and execution

- Repository selected: `browser-use/browser-use`
- Commit scanned: `68dd14f0b5203a086dac0f50acee6b3322e4bd7f`
- Commit date/subject: `2026-12-16T14:51:23-05:00` — fix(agent): recover from transient HTTP 429s after SDK retries (#6710)
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **2.112 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **335 diagnostic entries** (364 expanded occurrences): **149 error / 139 warning / 47 info**
- Coverage: 130 files scanned, 19 skipped

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 118 |
| `vend/markdown-in-comment` | 55 |
| `vend/step-numbered` | 55 |
| `test/fixed-sleep` | 39 |
| `long-comment` | 28 |
| `vend/obvious-comment` | 22 |
| `test/no-assertion` | 6 |
| `vend/cross-file-ref` | 3 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `changelog-marker` | [`tests/ci/test_repl.py:519`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/tests/ci/test_repl.py#L519) | <code>Roast r3-3: when the worker died between calls … group/job without killing it</code> | Docstring cites “Roast r3-3”, an opaque review-round artifact. The diagnostic starts on the second line; the excerpt includes the first for context. |
| `vend/cross-file-ref` | [`browser_use/agent/loop.py:99`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L99) | <code>DELIVERY_REPAIR = (  # bu-pi src/agent.ts:560, verbatim except tool names</code> | “verbatim” reference to another project/file/line (`bu-pi src/agent.ts:560`). |
| `vend/cross-file-ref` | [`browser_use/agent/loop.py:200`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L200) | <code># Ultrafast prints the page state after the cell's code, so its cells get 10 s more (Pi src/runtime.ts:257), out of</code> | Behavior tied to `Pi src/runtime.ts:257`, outside this repository. |
| `vend/obvious-comment` | [`bin/lint.sh:32`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/bin/lint.sh#L32) | <code># Use .venv directly without activating</code> | Restates the following `.venv` assignment. |
| `vend/markdown-in-comment` | [`bin/lint.sh:18`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/bin/lint.sh#L18) | <code>#   - Quick mode skips type checking. Always run full mode before pushing to CI.</code> | Bulleted markdown in a shell-script comment block. |
| `long-comment` | [`browser_use/agent/judge.py:200`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/judge.py#L200) | <code># The run's own settings for the judge's turn: OpenAI reasoning models put the reasoning effort at the start of the prompt</code> | Dense multi-line model/cache rationale compressed into long comment lines. |
| `vend/step-numbered` | [`browser_use/__init__.py:60`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/__init__.py#L60) | <code>_REMOVED = {  # 0.x top-level names -&gt; the 1.0 alternative</code> | Likely false positive: `0.x` is a version boundary, not a numbered step. |

## Notes

- No scan-limit truncation; 14 non-code files and 5 generated files were skipped.
- LFS smudge was skipped during cloning. The repository’s LFS rules cover only GIF assets, not scanned source files.
- `vend/step-numbered` fired on `0.x` version-migration text. Reporter assessment: false positive.
- `--fix --dry-run` succeeded here as a control after the two larger repositories failed preflight: 3.081 s, exit 0, 482 planned fixes in 54 files, 85 not auto-fixable. The patch contains 482 removed lines and 55 added lines.

## Reproduce

```sh
GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/browser-use/browser-use.git
cd browser-use
git rev-parse HEAD  # must equal 68dd14f0b5203a086dac0f50acee6b3322e4bd7f; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
