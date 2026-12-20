# `stop-ai-slop` v3 — Agent-First Deterministic Verification Harness

> **Strategy supersession (2026-05):** `docs/STRATEGY.md` is binding where this spec conflicts with it. Two corrections apply throughout: Rust is the target runtime and Node the legacy implementation (not an optional side experiment), and an expansion freeze is in effect — layers described here as "planned" are frozen aspirations, not commitments. The harness layers in this spec are experimental lab surface, not shipped-product claims.

> **Core thesis:** AI coding agents — not humans — are the primary users of `stop-ai-slop`. Agents lose context across turns, hallucinate imports and paths, spin in no-progress edit loops, and reward-hack tests or linters when blocked. Prompts alone do not reliably prevent this; deterministic gates with token-budgeted, machine-actionable remediation messages do.

## 1. Design Principles

1. **Same repository, explicit coherence breaks only.** v3 evolves `WhiteBite/stop-ai-slop` in place. Detector finding identity, baseline v2 fingerprints, MCP tools, hook payloads, and exit-code classes stay stable; the v3 CLI coherence overhaul deliberately breaks a small set of inconsistent invocation behaviors documented below (English default locale, cwd-relative positional paths, strict config keys, protected baseline rewrites, fail-closed hooks).
2. **Evidence-backed layers over linter bloat.** Every rule targets a failure mode empirically documented in autonomous AI coding sessions (reward hacking, hallucinated deps, spec/doc drift, dependency cycles, monolithic files, comment slop, invisible-char supply-chain attacks).
3. **Agent-first diagnostics (`--format agent`).** Default human output stays readable; `--format agent` emits strictly bounded diagnostics (top 5 findings, errors first) with:
   - `ERROR` / `WARN` location + rule ID
   - `GRAPH` (optional compact Unicode box-drawing diagram for cycles/thresholds)
   - `WHY` (concrete failure mode)
   - `FIX` (exact mechanical action)
   - `DO NOT` (anti-evasion prohibition targeting known agent shortcuts)
   - `IF BLOCKED` (explicit escalation channel — converts silent reward hacking into transparent reporting)
4. **Circuit breaker for spinning loops.** Repeated blocks on the same `(file, rules)` within a rolling window trigger a `LOOP DETECTED` banner instructing the agent to stop cosmetic rewrites and either delete the offending construct or escalate to the user.
5. **Two-speed language strategy.**
   - **Layers 1–2 & 5 (text / diff / regex / manifest checks):** top-10 languages via profile lexers (and lightweight tree-sitter queries in the Rust core).
   - **Layer 4 (module graph & architecture):** `TS/JS`, `Python`, `Go`, `Rust` first (plus `Kotlin` in the Rust/tree-sitter milestone).
6. **Zero-cycle self-dogfooding.** `skill/scripts/src/` itself must maintain 0 module cycles (`arch-dogfood` check in `--self-test`).

## 2. Five-Layer Rule Architecture

The canonical 21 comment & security rules (`RULES` in `src/rules.mjs`) remain untouched for v2 parity (`detekt-rules`, `playground`, JSON Schema, `llms.txt`). New v3 harness layers live in dedicated rule namespaces (`HARNESS_RULES` in `src/harness-rules.mjs`) and are invocable independently or together via `--harness`.

| Layer | CLI Flag | Rule Namespace | Purpose | Default Scope |
|---|---|---|---|---|
| **L1. Comment & Security** | `scan` / `--staged` / `--diff` / `--pre-tool` | `multi-line-comment`, `changelog-marker`, `vend/*` (21 rules) | Stop AI narration comments, stale changelogs, bidi/ZW/homoglyph Trojans | Diff or full repo |
| **L2. Anti-Reward-Hacking** | `--integrity` (or `STOP_AI_SLOP_INTEGRITY=1` in `--pre-tool`) | `integrity/test-skip`, `integrity/empty-catch`, `integrity/lint-suppress`, `integrity/stub-todo`, `integrity/assert-drop`, `integrity/harness-tamper`, `integrity/debug-residue`, `integrity/empty-test`, `integrity/py-pass-body`, `integrity/assertion-weakening`, `integrity/test-focus`, `integrity/coverage-threshold-drop`, `integrity/unterminated-expect`, `integrity/test-sleep`, `integrity/snapshot-only-test` | Catch agents cheating tests, swallowing errors, disabling linters, leaving fake-done stubs, or weakening harness config | Staged/ref diff or full scan |
| **L3. Structural Architecture** | `--arch` | `arch/module-cycle`, `arch/layer-boundary`, `arch/long-file`, `arch/long-function`, `arch/wide-directory` | Tarjan SCC cycles with cheapest cut + box-drawing diagram, layer boundaries, SLOC file/function limits (blank-line gaming immune), directory fan-out | Full repo or diff-scoped (`--diff` / `--staged`) |
| **L4. Hallucination & Doc Drift** | `--drift` | `drift/unresolved-import`, `drift/broken-doc-ref` | Catch nonexistent relative imports, unlisted/hallucinated packages (`package.json`/`Cargo.toml`/`pyproject.toml`/`go.mod`), and stale paths / `npm run` scripts / missing symbols (`file#symbol`, bare `name()` beside one source path) in `AGENTS.md`/`CLAUDE.md`/`SKILL.md`/`docs/*.md` | Full repo or diff-scoped |
| **L4b. Structural Clones** | `--clones` | `clone/block-dup` | Catch copy-pasted code blocks (Type-2 identifier-normalized SLOC windows) and direct the agent to reuse an existing helper | Full repo or diff-scoped |
| **L5. Deep Type Graph (Rust core)** | Planned (Rust M3) | `arch/type-tangle`, `arch/field-leak`, `arch/shallow-module` | Cross-file type graph via in-process `tree-sitter` + `oxc_resolver` + `rayon` | Full repo (incremental cache) |

Three L2 rules are diff-mode only — `integrity/test-skip`, `integrity/lint-suppress`, `integrity/premature-exit` (marked `diffOnly` in the rule table): they fire on added lines in `--staged`/`--diff` and at the write-time gate, but are skipped in full scans because the meaningful question is whether the current change introduces the cheat, not whether the repo contains any (conditional skipif/type:ignore/platform-guard exit are legitimate idioms).

Within `--drift`, the `meta/*` namespace (`meta/commit-opener`, `meta/ai-signature`, `meta/generic-entry`, `meta/template-placeholder`, `meta/emoji-bullet`) audits agent-written prose artifacts — commit-message templates, `.git/COMMIT_EDITMSG`, `CHANGELOG*`/`HISTORY*`/`RELEASES*`, GitHub/GitLab PR/MR templates — for AI-typical filler. Three experimental rules extend the surface to raw commit messages and PR bodies scanned via `commit-msg`/`--prose --commit-msg|--pr-body` (`meta/cot-leak` chain-of-thought residue, `meta/test-claims` template test-status claims, `meta/files-changed-retelling` file-by-file diff retelling; commit/PR kinds only, never changelog). Shape grammar is precision-locked: test-claims require the plural test-word and a payload-closing status word (imperative `test: pass args` and gitmoji `✅ test(): pass options` stay out), runner/command mentions exempt as evidence; files-changed counts contiguous bullet runs with asterisk bullets exempt (GNU ChangeLog genre) — it is a retelling-shape detector and does not compare against the actual diff. Quoted matter (backticks, straight/curly/guillemet quotes incl. multi-line, markdown blockquotes) is masked. Recall is pinned offline by the frozen wild cohort `skill/scripts/selftest/fixtures/meta-recall-cohort.json` (repo+sha+label per entry). All rules are `advisory` (reported, never block). Target paths are a fixed routing table plus the `metaArtifactPaths` globs in `.stop-ai-slop.yaml`; arbitrary markdown is not scanned.

P8.4 verification refinements, superseding shorthand in the previous paragraph: explicit `--commit-msg`/`--pr-body` input kinds override filename inference and are mutually exclusive. In test-claims, imperative verb chains before `tests` (`make/ensure/fix/... tests pass`) are work statements, not status assertions. Straight-quote masking is stateful across lines but ignores quotes inside inline/fenced code, backslash-escaped quotes, and opening inch marks after digits; range masking preserves author voice before and after a quotation on the same line, and all meta rules consume the same quotation mask. Only tab-indented asterisk path entries are exempted as GNU ChangeLog form; unindented markdown asterisk bullets remain in scope. `pinnedWithoutMessage` cohort members are metadata-only provenance pins and are neither executed nor counted as raw recall/precision.

Combined entry point: `stop-ai-slop --harness [--diff <ref> | --staged] [--format agent|text|json|sarif]`. All harness thresholds, layer matrices, monotone cycle allowlists, and per-rule severities live in `.stop-ai-slop.yaml` (`harnessRules`, `archMaxFileLines`, `archMaxDirEntries`, `archMaxFunctionLines`, `archAllowCycles`, `archLayers`, `cloneMinLines`).

### CLI coherence contract

- `scan` is a legacy positional command and is valid only as argv[0]; every other token is a flag or a positional path. Meta flags (`--help`, `--version`, `--lang`, `--path-base`) never select a mode, and `--help` wins over semantic conflicts after lexical validation.
- Mutually exclusive modes fail with `conflicting modes: <first> and <second>` in canonical order; flags are validated against a per-mode matrix and exit 2 when used outside their mode.
- Positional paths default to `--path-base cwd` (also `STOP_AI_SLOP_PATH_BASE`): running from a repository subdirectory scopes `.` to that subdirectory and prints the base diagnostic. `--path-base repo` restores root-relative v2 behavior.
- Configuration is strict by default: unknown keys and malformed lines are exit-2 errors with file/line; near misses receive a Damerau-Levenshtein did-you-mean hint, `x-*` keys are extension points, inline `[a, b]` lists are accepted, and `configVersion: 2` selects legacy warn-and-ignore parsing.
- Baseline lines are validated on read. Rewriting an existing baseline requires `--force`; `--dry-run` previews, scoped rewrites require `--merge`, and `--force --reset` is the explicit malformed-file escape hatch.
- Git hooks installed by `--install` fail closed by default. `--hook-failure open` preserves local-development degradation for exit 1 without slop findings and other execution failures, but operational exit 2 always propagates.

`--harness` means the core deterministic layers (comments + integrity + arch + drift + clones), not every optional specialized layer such as UI, prose, receipt, mutation, trend, or epistemic hooks.

## 3. Agent Output Protocol (`--format agent`)

```text
STOP-AI-SLOP HARNESS [FAIL] — 2 error(s), 1 warning(s) (showing top 5 max)

[1/3] ERROR [arch/module-cycle] skill/scripts/src/fix.mjs:9
GRAPH:
  fix.mjs
   └─▶ fixsuggest.mjs
        └─▶ git.mjs
  ━━━▶ fix.mjs  (cheapest cut: 1 import)
WHY: Circular module imports break tree-shaking, load order, and agent localization.
FIX: Extract shared symbol (`readScannable`) into a leaf module (e.g. `diskio.mjs`) to cut the dashed edge.
DO NOT: Do not suppress this rule or inline duplicate code across both files to hide the import.
IF BLOCKED: Report the exact circular dependency and ask which module owns the boundary.
```

Budget guarantees:
- Hard cap of **5 findings** per output (sorted `error` before `warning`, then deterministic `rel`, `lineNo`, `rule`).
- Suppressed tail prints a single count line (`... +N more finding(s) hidden; fix the above first and re-run`).
- Zero ANSI escape sequences in `--format agent` (clean tokens for LLM context windows).

## 4. No-Progress Spinning Circuit Breaker (`src/spinner.mjs`)

- Triggered inside `--pre-tool` (can be disabled via `STOP_AI_SLOP_NO_BREAKER=1`; state path overrideable via `STOP_AI_SLOP_STATE`).
- Key: normalized `(filePath, sortedRuleIds.join(","))`.
- Rolling TTL: 10 minutes; bounded to 200 entries; clean writes to `filePath` reset all strike counters for that file.
- Threshold: **3 consecutive blocks** on the same `(filePath, rules)` appends a `LOOP DETECTED` escalation directive:
  - Instructs the agent to stop making cosmetic rewrites, delete the offending block cleanly, or pause and ask the human for clarification.

## 5. SARIF 2.1.0 Contract

`toSarif()` emits GitHub Code Scanning–compliant SARIF 2.1.0 with:
- RFC-3986 percent-encoded forward-slash `artifactLocation.uri`
- `ruleIndex` pointing into `tool.driver.rules` (covering both `RULES` and `HARNESS_RULES`)
- `partialFingerprints["stop-ai-slop/v2"]` reusing canonical v2 fingerprints
- `region.startLine`, `region.startColumn: 1`, and `region.endLine` for multi-line findings
- `relatedLocations` for cross-file findings (`arch/module-cycle`, etc.)

## 6. Rust Native Core & Differential Migration Plan

Per `docs/STRATEGY.md`, Rust is the target runtime and Node the legacy implementation: the Rust binary (`stop-ai-slop-rs`) is being brought to full CLI/mode parity to become the primary shipped artifact, while the zero-install Node runtime (`>= 18`) remains the reference implementation and fallback until parity is complete, then freezes.

### Workspace Layout (Rust Milestone)
```text
crates/
  slop-core/       # 21 L1 rules, profiles, invisible-char scanner, baseline v2, config YAML
  slop-integrity/  # L2 anti-reward-hacking diff & file rules
  slop-arch/       # L3+L5 Tarjan SCC, tree-sitter (TS/JS/Py/Go/Rs/Kt), oxc_resolver, layer boundaries
  slop-drift/      # L4 manifest/import resolver + markdown doc-ref verifier
  slop-format/     # text, agent, json, sarif, rdjson, box-drawing picture renderer
  slop-cli/        # CLI + MCP stdio server + PreToolUse/PostToolUse hook binary
```

### Parity Gate (`rust-anything` Differential Oracle)
The Rust port is accepted **only** when `node skill/scripts/gen-oracle.mjs --diff-bin ./target/release/stop-ai-slop` passes **100%** against `tests/oracle/v2-oracle.json` across:
- All 21 comment & security rules (positive, negative, multilingual, directives, generated files)
- Baseline v2 fingerprints, autofix diffs, pre-tool shape-gating, and SARIF/agent output contracts
- Integrity, Arch, and Drift test vectors

See `docs/RUST_MIGRATION.md` for step-by-step migration milestones, crate dependencies, and benchmarks, and `docs/ROADMAP.md` for the multi-domain v3.1 → v4.0 roadmap (code, architecture, deterministic UI/design, prose/RU, and epistemic/anti-sycophancy hooks).

## 7. Kill Criteria & Non-Goals

- **No LLM calls inside the scanner.** Every check must stay 100% deterministic, offline, and fast.
- **No external runtime npm dependencies** in the Node package (`package.json` stays zero-dep).
- **Co-ship gate remains enforced.** Never alter detector semantics and baseline semantics in the same PR (`check-coship.mjs`).
- **False-positive discipline.** Any new rule whose precision drops below 95% on real repos must be demoted to `warning` or tightened before enabling in default gates.
