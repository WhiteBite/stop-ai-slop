# `crewAIInc/crewAI` scan evidence

## Snapshot and execution

- Repository selected: `crewAIInc/crewAI`
- Commit scanned: `2bb1c263cc929d83139bf4935ed4142f838515e2`
- Commit date/subject: `2026-12-20T20:45:08-03:00` — fix(agent): keep the tool calls that ran before an approval pause (#11101)
- Scanner: `npx -y stop-ai-slop@latest` = `3.0.1+rules.2`
- Scan command, run from the clone root: `npx -y stop-ai-slop@latest scan . --format json --lang en`
- Scan time: **16.064 s**; exit code `1` (1 means the gate fired, not that the scanner crashed)
- Result: **88 diagnostic entries** (117 expanded occurrences): **39 error / 49 warning / 0 info**
- Coverage: 9,999 files scanned, 46,249 skipped
- Coverage limitation: **46,113 files skipped by the scanner's 10,000-file cap**; results are a deterministic sorted prefix, not whole-repository coverage

## Most frequent rules

| Rule | Diagnostic entries |
| --- | ---: |
| `multi-line-comment` | 35 |
| `vend/cjk-noise` | 34 |
| `vend/markdown-in-comment` | 6 |
| `vend/obvious-comment` | 5 |
| `long-comment` | 4 |
| `vend/file-summary-header` | 2 |
| `vend/section-divider` | 2 |

## Sample findings

Samples were chosen for rule diversity and legibility, not as a random sample. “Assessment” is the report author’s classification of what the matched text represents.

| Rule | Permalink at scanned commit | Evidence excerpt | Assessment |
| --- | --- | --- | --- |
| `vend/file-summary-header` | [`.env.test:1`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/.env.test#L1) | <code># =============================================================================</code> | Banner-style file-purpose header in a test environment file. |
| `vend/obvious-comment` | [`.env.test:109`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/.env.test#L109) | <code># Databricks Credentials</code> | Section label restates the credential variable names below. |
| `long-comment` | [`.env.test:122`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/.env.test#L122) | <code>#FAILED tests/test_context.py::TestPlatformIntegrationToken::test_platform_context_manager_basic_usage - AssertionError: assert 'fake-platform-token' is None</code> | Pasted pytest failure output preserved as environment-file comments. |
| `multi-line-comment` | [`.github/workflows/codeql.yml:1`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/.github/workflows/codeql.yml#L1) | <code># For most projects, this workflow file will not need changing; you simply need</code> | Boilerplate workflow-template instructions left in the workflow. |
| `vend/markdown-in-comment` | [`.github/workflows/codeql.yml:28`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/.github/workflows/codeql.yml#L28) | <code>#   - https://gh.io/recommended-hardware-resources-for-running-codeql</code> | Bulleted reference links embedded in workflow comments. |
| `multi-line-comment` | [`conftest.py:77`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/conftest.py#L77) | <code># MockClientResponse is normally built inside aiohttp's running loop, so</code> | Multi-line compatibility rationale. Reporter note: this is useful constraint documentation, illustrating the breadth of the policy. |
| `vend/cjk-noise` | [`docs/edge/enterprise-api.ko.yaml:19`](https://github.com/crewAIInc/crewAI/blob/2bb1c263cc929d83139bf4935ed4142f838515e2/docs/edge/enterprise-api.ko.yaml#L19) | <code>description: 대시보드의 실제 crew URL로 교체하세요</code> | Likely false positive: ordinary Korean prose in a localized OpenAPI YAML file. |

## Notes

- Severe scope truncation: the scanner warning reported the first 10,000 of 56,113 collected files. `docs/` alone contains 53,782 tracked files, so this run is not evidence about most of the Python library.
- 34 of the 88 diagnostics are `vend/cjk-noise` entries in Korean OpenAPI YAML translations. Reporter assessment: these are false positives in localized prose data, not generation artifacts.
- This report is retained because the target list was fixed before scanning; dropping it would hide a scanner scaling and false-positive limitation.

## Reproduce

```sh
GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/crewAIInc/crewAI.git
cd crewAI
git rev-parse HEAD  # must equal 2bb1c263cc929d83139bf4935ed4142f838515e2; if upstream moved, fetch that commit or use a full clone
npx -y stop-ai-slop@3.0.1 scan . --format json --lang en  # pinned equivalent; the original invocation used mutable @latest
```

A depth-1 clone does not contain arbitrary older commits; once the branch moves, exact reproduction may require cloning the full repository or fetching the commit by SHA.

A hit is a policy match. It is not proof that the line was written by an AI system.
