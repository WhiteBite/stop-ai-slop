# Competitive benchmark — hands-on

Date: 2026-12-08. Environment: Windows, Node v24.12.0, npm 11.6.2, Python 3.12.0, uv 0.11.8.
All tools installed into a scratch dir outside the repo (`%TEMP%\slop-bench`, `%TEMP%\slop-bench2`); nothing committed.

## Corpora used

- `tests/quality-corpus/corpus.json` — 241 labeled entries (128 slop / 113 clean, 40 rules, 22 extensions), materialized as real files under `corpus/`.
- `detbench-corpus.json` — 181 real blocked agent comments (all `multi-line-comment`), materialized as comment-only files under `detbench/`.
- `targets/` — 10 handcrafted files exercising code-level slop our comment detector does not cover (empty/bare/silent `except`, `catch {}`, `console.log` in catch, `as any`, TODO stub, "In a real app…" placeholder, `eval`, hardcoded key, Go ignored error, Ruby empty rescue, AI-gradient CSS, clickable div, icon-only button).

Methodology note: "file-level hit" below means *any* finding on the file. Corpus `clean` labels apply to one named rule only, so file-level FP counts overstate false positives. The rule-level figures in `tests/quality-corpus/score.mjs` are author-labeled corpus agreement for this corpus snapshot (then precision 93.5%, FPR 7.5%), not production precision or a real-world false-positive rate.

## Verdict table

| Tool | Install | Rules | slop files hit (of 86) | clean files flagged (of 80) | detbench recall | Unique catches | Misses |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **stop-ai-slop (ours)** | repo, `node skill/scripts/scan.mjs` | ~60 comment rules + integrity/arch/drift/clones/ui/prose/verify layers | 80/86 file-level (positive-label recall 100% on this corpus snapshot) | 10/80 file-level (6 rule-level FP) | **181/181** | see below | — |
| **aislop** (`aislop@0.24.0`, scanaislop/aislop) | `npm i aislop` — 199 packages (react, ink, biome, oxlint, typescript); heavy; MIT | 108 checks (ai-slop engine ~50 + bundled eslint/ruff/format/complexity/security) | 37/86 any-engine; **18/86 ai-slop engine only** | 29/80 any-engine (mostly lint/format noise); 8/80 ai-slop only | 5 files, only 74/181 supported (Dart etc. unsupported) | swallowed-exception, bare/broad except, `as any`, TODO-stub, print-debug, unwrap, complexity, security | almost all comment-shape rules: multi-line runs, file headers, dividers (partial), changelog markers, bidi/zero-width, cjk-noise, ticket/cross-file refs, ai-vocab density |
| **@dannote/sloplint** (`@dannote/sloplint@0.2.0`) | `npm i @dannote/sloplint` — ast-grep napi bindings; MIT; fast | ~10 comment + error-handling rules, 8 languages | 8/86 | 7/80 | 8 files / 24 line findings of 181 | empty-error-handler, silent-exception, log-in-error-handler, apologetic/ai-generated/placeholder comments | nearly everything else we cover; no multi-line-comment concept |
| **fixmyslop** (`fixmyslop@0.6.8` npm → Python CLI via uvx/pipx; PyPI same name) | npm shim worked because Python 3.12 + uv present; auto-installed 28 PyPI deps incl. openai; MIT; scan ~0.33 s/151 files | 71 rules (slop/sec/deps/docs/a11y/ui) | 7/86 any; **1/86 slop+sec only** | 6/80 | **0 issues on 118 supported files** | sec/leaked-key (`sk-live-…`), placeholder-impl, bare-except, empty-catch, debugger, narrating-comment, UI/a11y rules, phantom-import | all comment-shape rules; multi-line comments invisible to it |
| **sloplint (mattbaconz)** (`@sloplint/cli@0.3.0`) | `npm i @sloplint/cli` — zero deps, instant; MIT. Note: npm `sloplint` is a *different, unpublished* package — the real one is scoped | ~44 rules: UI-*, SEC-*, BE-*, COPY-*, TEST-*, MOTION-* | ~1/86 (queue.mjs BE-005) | 0 on corpus | 0 | BE-003 unbounded-fetch (autofix `timeout=10`), BE-001 swallowed-error, SEC-004 prompt-injection, SEC-005 client-only-auth, SEC-006 unverified-webhook, UI design rules, tautological-test | all comment-narration rules except placeholder-stub (BE-005); no step/divider/summary-header detection |
| **ui-craft-detect** (`ui-craft-detect@0.13.0`) | `npm i ui-craft-detect` — zero deps; MIT | 16 UI/CSS rules only | n/a — scans only UI-ish files (22 of corpus) | 0 | n/a | purple-cyan-gradient, transition-all, bounce easing, uppercase-heading, icon-only-button, image-no-dimensions | everything non-UI |

## Patterns they catch that we don't

Concrete, verified on `targets/`:

- **Swallowed/silent exceptions in code** (aislop `swallowed-exception`, `python-bare-except`, `python-broad-except`; @dannote `silent-exception`, `empty-error-handler`; matt `BE-001`; fixmyslop `slop/swallowed-exception`, `slop/bare-except`). We only see comments; `except Exception: pass`, `catch {}`, `rescue => e` with empty body are invisible to us. This is the biggest genuine gap — all four code-aware tools flag it.
- **`console.log` / `print()` leftovers** (aislop `console-leftover`, `python-print-debug`; fixmyslop `slop/console-log`, `slop/print-stacktrace`). We have no code-level debug-output rule in the comment gate.
- **`as any` / unsafe casts** (aislop `unsafe-type-assertion`, `double-type-assertion`).
- **TODO/FIXME/HACK markers** (aislop `todo-stub`; fixmyslop has related; matt BE-005 caught `// TODO:` in t3.ts and queue.mjs). We have `vend/generic-todo` but it is narrower (comment-shape, not marker scanning).
- **Hardcoded secrets / eval** (fixmyslop `sec/leaked-key` fired on `sk-live-…` in t7.py; aislop `security/hardcoded-secret`, `security/eval`).
- **Unbounded outbound calls** (matt `BE-003` fired on `requests.get` without timeout in t1.py, with an autofix inserting `timeout=10`).
- **UI/UX anti-patterns**: purple-cyan gradients, `transition: all`, bounce easing, glassmorphism, generic CTAs, icon-only buttons, dead links, off-palette colors (ui-craft-detect 16 rules, fixmyslop ~20 `ui/*` rules, matt `UI-*`). We have a `--ui` layer (WCAG/a11y/motion) but it is opt-in and oriented differently.
- **Security rules**: permissive CORS, SQL interpolation, prompt injection, unverified webhooks, client-only auth (fixmyslop `sec/*`, matt `SEC-*`).
- **Structural code quality**: function-too-long, deep-nesting, thin-wrapper, empty-function, duplicate-function, N+1 queries, tautological tests (aislop code-quality engine, fixmyslop `slop/duplicate-function`, `slop/empty-test`, matt `BE-002`, `TEST-001`).
- **Rust `.unwrap()` in non-test code** (aislop `rust-non-test-unwrap`) — fired 3× on our own corpus files.
- **Hallucinated/undeclared imports** (aislop `hallucinated-import`, fixmyslop `deps/phantom-import`, `deps/undeclared-import`).

## Patterns we catch that they don't

Verified misses on our corpora:

- **Multi-line comment runs** (`multi-line-comment`): detbench is 181/181 for us; aislop flagged 5 files, @dannote/sloplint 8 files, fixmyslop 0, matt 0. None has an equivalent "consecutive comment lines" rule.
- **File-summary headers** (`vend/file-summary-header`), **section dividers** beyond ASCII rules (`vend/section-divider` — @dannote has a basic one, aislop catches decorative separators only sometimes), **step-numbered comments** in non-English/Rust/Lua files, **"This function…" openers** beyond English patterns, **changelog markers**, **markdown-in-comment**, **cross-file references**, **research citations** `(Smith et al., 2019)`, **AI plan narration**, **AI-vocab density**, **CJK noise**, **self-suppression** (`stop-ai-slop-ignore` in the same diff), **ticket refs**, **zero-width chars**, **BiDi controls** — all missed by every competitor tested. @dannote/sloplint caught `(Smith et al., 2019)` once as `obvious-comment`, but nothing else.
- **Language coverage for comments**: our profiles cover `.feature`, `.gitignore`, `.yml`, `.sql`, `.lua`, `.hs`, `.kt`, `.rb`, `.sh` etc.; aislop reported 37/181 detbench files unsupported (Dart dominant) and fixmyslop scanned only 118/181.
- **Non-comment layers**: `--integrity` (test-skip, empty-catch in *tests*, harness tamper), `--arch` (import cycles, layer boundaries), `--drift` (hallucinated imports in agent docs), `--clones` (duplicate blocks), `--verify`/`--mutate` (receipt-bound verification), `--prose` (EN+RU docs rhetoric). No competitor offers anything close to verify/mutate.

## Install friction & surfaces

- **aislop**: heaviest install (199 pkgs, pulls React/Ink TUI, Biome, oxlint, TypeScript 6). Needs external linters for full coverage (`golangci-lint`, `rubocop`, `cppcheck` reported missing). Surfaces: `scan`/`ci`/`fix`/`agent`/`baseline`/`hook install`/`init` (CI workflow)/`aislop-mcp` — the most complete hook+CI story of the set, but much of its slop signal is delegated to generic linters, so on comment slop it underperforms us.
- **@dannote/sloplint**: trivial install, instant, ast-grep napi. CLI only — no hook/CI/baseline commands observed. 10 rules; good error-handling coverage, thin comment coverage.
- **fixmyslop**: npm package is a Node shim that resolves a Python install via uvx/pipx — worked here only because Python+uv exist; on a bare machine it would fetch Python tooling. 71 rules but shallow per-rule; `scan_mode: rules` by default. Rich surfaces claimed and present in CLI: `hook`, `init` (config+agent skill+MCP+CI), `baseline`, `mcp`, `fix`, LLM review pass (`--llm`).
- **@sloplint/cli (mattbaconz)**: zero-dep single-package install, instant. Surfaces: `check --fix/--changed/--format github|sarif`, `init` (generates DESIGN.md + agent rule files), `hook` (Claude Code stdin hook), `--hooks` on init, presets. Different philosophy: design-system-driven linting, not comment slop.
- **ui-craft-detect**: zero-dep, instant. Surfaces: `hooks install` (Claude Code `.claude/settings.json`, Cursor), `ci install` (GitHub Action), pre-commit via `init-hook`, SARF/markdown/review-json output, `--fix` for transition-all/bounce. UI-only scope.

All five ship MIT licenses.

## Bottom line

On *comment-shaped* AI slop — our actual product surface — we dominate: detbench 181/181 vs best competitor 8 files (@dannote) / 5 files (aislop). Competitors are stronger on *code-semantic* slop (swallowed exceptions, secrets, unbounded calls, UI design tells, structural complexity) because they parse/execute-adjacent analysis rather than scan comment text. The actionable gaps for us, in priority order: (1) empty/swallowed catch and bare-except detection (every competitor has it; our `--integrity` layer partially covers empty-catch but only in diff/test contexts), (2) TODO/FIXME marker scanning, (3) console/print leftovers, (4) `as any`/unsafe assertions, (5) hardcoded-secret screening. UI-design rules are a crowded, low-differentiation niche (three separate tools) — not worth matching head-on.
