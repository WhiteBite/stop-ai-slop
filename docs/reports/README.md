# stop-ai-slop public scan evidence

Scan date: 2026-12-21. Scanner: npm package `stop-ai-slop@latest`, resolved to `3.0.1+rules.2`. The published package was used for every scan; the repo-local scanner was not used.

These artifacts answer a narrow question: what does the detector report when run over public repositories outside its pinned evaluation cohort? The detector is rule-based rather than trained, and none of the seven target repositories appears in `bench-history.json`; that is the limited, checkable sense in which these scans are out-of-sample. This cannot prove that detector authors never saw similar output elsewhere. The reports do not prove AI authorship of any matched line. They are also not a prevalence estimate: targets were selected deliberately, not randomly.

## Target selection, fixed before scanning

The following seven repositories were selected before any target was scanned. Selection favored public, actively moving, post-2023 AI-tooling or agent-adjacent projects with enough code to exercise the scanner, across TypeScript, Python, Go, and Rust. Pre-2023 mature general-purpose projects and tiny demo repositories were excluded. No selected repository was dropped from reporting.

| Selected repository | Main language(s) | Selection rationale |
| --- | --- | --- |
| `google-gemini/gemini-cli` | TypeScript | 2025-launched terminal agent; high-velocity TypeScript monorepo. |
| `cline/cline` | TypeScript | AI coding assistant created in the post-2023 agent era; large TypeScript monorepo. |
| `sst/opencode` | TypeScript / Rust | Very active agentic coding tool; mixed TypeScript/Rust monorepo. |
| `All-Hands-AI/OpenHands` | Python / TypeScript | Open agentic software-development platform; active mixed Python/TypeScript repository. |
| `crewAIInc/crewAI` | Python | High-velocity Python agent framework with a large documentation tree. |
| `charmbracelet/crush` | Go | 2025-era Go terminal AI coding agent. |
| `browser-use/browser-use` | Python | High-velocity Python browser-automation agent project. |

## Method

For each repository:

```sh
git clone --depth 1 https://github.com/OWNER/REPO.git
cd REPO
npx -y stop-ai-slop@latest scan . --format json --lang en
```

Four final clones used `GIT_LFS_SKIP_SMUDGE=1` (`cline/cline`, `sst/opencode`, `crewAIInc/crewAI`, `browser-use/browser-use`) to avoid unnecessary binary downloads during cloning. In the two clones that actually use LFS (`cline` and `browser-use`), `.gitattributes` restricts LFS to GIF assets; scanned source files were present normally. The variable had no effect in the two repositories without LFS rules.

Environment: Windows/MSYS (`MINGW64_NT-10.0-26300`), Node v26.15.0, npm 11.21.3, git 2.56.1.windows.2. Timings include `npx` startup and the scanner’s Node fallback; they are end-to-end CLI timings, not microbenchmarks.

`@latest` is mutable; for byte-for-byte future reproduction use `stop-ai-slop@3.0.1`, the version resolved during these scans.

`diagnostic entries` are entries in the scanner JSON. The scanner coalesces some repeated same-rule findings and records `occurrenceCount`; “expanded occurrences” sums that field.

## Results

| Report | Commit | Files scanned / skipped | Scan-limit skips | Time (s) | Diagnostics E/W/I | Expanded occurrences | One-line result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| [google-gemini/gemini-cli](google-gemini-gemini-cli.md) | `84cf74b131` | 2,771 / 316 | 0 | 56.542 | 4,385 total: 2,043/2,067/275 | 5,004 | 4,385 entries; dense step numbering, changelog-style comments, and first-person test-maintenance narration. |
| [cline/cline](cline-cline.md) | `9989d14323` | 4,128 / 458 | 0 | 49.253 | 5,665 total: 3,584/1,665/416 | 6,630 | 5,665 entries; two contested user/spec-phrasing hits plus stepwise release-script comments. |
| [sst/opencode](sst-opencode.md) | `b7df66701c` | 9,856 / 8,264 | 3,856 | 87.443 | 15,089 total: 9,941/5,064/84 | 15,971 | 15,089 entries in a truncated scope; numbered banners, exact cross-file line references, and dense headers dominate. |
| [All-Hands-AI/OpenHands](all-hands-ai-openhands.md) | `e0e833d08c` | 2,986 / 202 | 0 | 44.826 | 3,805 total: 3,076/641/88 | 3,955 | 3,805 entries; includes user/spec-phrasing hits that require careful domain-context interpretation. |
| [crewAIInc/crewAI](crewaiinc-crewai.md) | `2bb1c263cc` | 9,999 / 46,249 | 46,113 | 16.064 | 88 total: 39/49/0 | 117 | 88 entries, but the scan stopped at the 10,000-file cap inside a 56,248-file checkout; mostly metadata/docs were covered. |
| [charmbracelet/crush](charmbracelet-crush.md) | `6b6bdf829a` | 1,603 / 421 | 0 | 6.710 | 3,362 total: 2,189/1,171/2 | 3,455 | 3,362 entries; direct “as per requirements” narration, changelog-history comments, banners, and numbered workarounds. |
| [browser-use/browser-use](browser-use-browser-use.md) | `68dd14f0b5` | 130 / 19 | 0 | 2.112 | 335 total: 149/139/47 | 364 | 335 entries; cross-project line references, review-round artifacts, and pasted operational rationale in a small checkout. |

## Aggregate

- Repositories scanned and reported: **7 of 7 selected; none dropped**.
- Zero-finding repositories: **0 of 7**. This is not evidence of universality: the cohort deliberately favored high-churn AI-tooling repositories, and the detector policy is intentionally broad.
- Diagnostic entries: **32,729** (21,021 error / 10,796 warning / 912 info); expanded occurrences: **35,496**.
- Files scanned: **31,473**; files skipped: **55,929**.
- End-to-end scan time: **262.950 s total**, mean **37.564 s**, median **44.826 s**. Range: 2.112–87.443 s. At monorepo scale on this Windows/Node-fallback setup, speed is not evidence in the scanner’s favor.
- `multi-line-comment` accounts for **20,146 entries** (61.6% of all diagnostics). Totals are therefore highly sensitive to that strict style rule.
- Non-`test/*` entries: **31,822**; entries in comment/security policy rules after excluding `test/*`: **31,696 comment-policy + 126 security**.

## Reproducibility check

Four repositories were scanned twice with the same published command. In all four cases the second JSON file was byte-identical to the first:

| Repository | SHA-256 of JSON output |
| --- | --- |
| `google-gemini/gemini-cli` | `4cd0f4895ae5dcd37417f95b38ed2d62efc1000a5d6825b7dc976e9159803dd0` |
| `All-Hands-AI/OpenHands` | `4e21f0788aa1b6aea102e38ba794be1ffac87965c54922497ff2427ab0fcbac0` |
| `charmbracelet/crush` | `e9386ff0fd42e9eec75910ffbee35f4e61094989301c5dc0ad30a50e6664d4f0` |
| `browser-use/browser-use` | `94b709bc4703109ab27097cbd86a530820b707e3d6d07801e84ebca30c9cb562` |

Permalink verification: 55 unique sample permalinks were extracted from these reports. Every embedded commit SHA matched one of the seven scanned SHAs, every sample row corresponded to a scanner JSON diagnostic at the exact rule/path/line, and all 55 URLs returned HTTP 200 when checked.

## Fix dry-run outcome

The “most actionable” target was selected objectively as the repository with the most expanded occurrences in scanner-declared fixable rules: `sst/opencode` (15,074). Its dry run did not produce a patch:

```text
npx -y stop-ai-slop@latest --fix --dry-run . --lang en
exit 2 after 53.890 s
slop-gate: fix preflight failed: packages/desktop/apps/desktop/src/shell/view/home/search.rs: mixed or unsupported line endings
```

A second large-repository attempt (`cline/cline`, 5,849 expanded fixable-rule occurrences) also exited 2 after 46.888 s because a test file contains NUL bytes. The underlying preflight observations are legitimate; the limitation is that the fixer emits no partial dry-run patch.

As a control, `browser-use/browser-use` completed `--fix --dry-run` in 3.081 s with exit 0: **482 planned fixes in 54 files; 85 not auto-fixable**. The unified diff contains **482 removed lines and 55 added lines**. This control is not a substitute for the failed large-repository run.

## Scanner limitations and defects observed

These are included because evidence artifacts lose value if they hide defects in the measuring instrument:

1. **Missing native package:** every run printed `native platform package @stop-ai-slop/win32-x64 is not installed; using the Node implementation`. The npm registry returned E404 for `@stop-ai-slop/win32-x64` even though `stop-ai-slop@3.0.1` declares it as an optional dependency. Timings therefore reflect the Node implementation on Windows.
2. **Localization defect:** `--lang en` did not localize rule messages in JSON output; messages remained Russian. Paths, lines, rule IDs, severities, and counts were still machine-readable.
3. **Hard scan cap:** scanning truncates to 10,000 files in sorted order. This materially affected `crewAIInc/crewAI` and `sst/opencode`; their reports are labeled partial.
4. **Internationalization false positives:** 34 `vend/cjk-noise` findings in CrewAI were ordinary Korean OpenAPI prose in `.ko.yaml` files. This rule is too broad for localized structured prose.
5. **Version-number false positive:** `vend/step-numbered` treats text such as `0.x` as a numbered step in `browser_use/__init__.py`.
6. **Documentation-convention tension:** idiomatic Go package comments and Rust module docs are flagged as file summaries/multi-line comments. Some are legitimate contract documentation, so counts are policy matches rather than defect counts.
7. **Test extraction warnings:** large TypeScript repos emitted warnings such as zero extractable test blocks in runner-collected files and uncertain TSX constructs. `test/*` diagnostics are included in the raw counts but are not the core evidence in the curated samples.
8. **All-or-nothing fix preflight:** one unsupported file prevents any dry-run patch from being produced for a large repository.
9. **Domain-vocabulary collisions:** `vend/ai-plan-narration` matches phrases such as “the user asked” and “per the spec” even in agent products where users and specifications are ordinary domain concepts. Several curated examples are therefore explicitly labeled contested rather than treated as proof of prompt leakage.
10. **Functional directive false positive:** `.goreleaser.yml` in Crush has a `yaml-language-server` schema comment and a Vim modeline; `vend/file-summary-header` treats those functional directives as a file-summary header.

## Interpretation constraints

- A diagnostic is a match against this scanner’s policy, not proof of AI authorship or proof of low-quality code.
- Counts cover every scanner-supported tracked file in scope, including tests, examples, scripts, workflows, and other non-production files. They are not production-source-only counts.
- Some matched comments state real constraints and are useful to a maintainer. The curated tables call out examples where the reporter considers the match defensible or a likely false positive.
- Permalinks use the exact commit SHA that was scanned. Two repository names redirect on GitHub (`sst/opencode` to `anomalyco/opencode`, and `All-Hands-AI/OpenHands` to `OpenHands/OpenHands`); the canonical redirected names are used in links.
- Raw JSON output is not checked in because the scan artifacts range from 25 KB to 4.2 MB and are reproducible from the recorded commit SHAs and the pinned package version.

## Most direct finding

The clearest single hit is in browser-use: [`tests/ci/test_repl.py:519`](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/tests/ci/test_repl.py#L519). The diagnostic starts on the second line of this docstring:

```py
"""Roast r3-3: when the worker died between calls, the next call started a new one and dropped the old process
group/job without killing it; a process the old cell started kept running (and driving the browser)."""
```

The scanner classifies the finding as `changelog-marker`; it does not detect the string `Roast r3-3` itself. The block is still a strong evidence sample because an opaque review-round identifier and old/new behavior history are embedded in the test docstring. This is more compelling than the `vend/ai-plan-narration` matches in agent products: several of those matches use “user” or “spec” as legitimate domain vocabulary and are labeled contested in the per-repo tables.
