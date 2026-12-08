# NATIVE-03 spec: Deep Type Graph and AST clones

Status: proposal awaiting accept/reject decision. Nothing below is implemented.
Backlog ID: NATIVE-03. Related: `docs/V3_SPEC.md` L5, `docs/RUST_MIGRATION.md` M3,
`crates/slop-arch`, `crates/slop-clone`.

## Scope decision required first

Two candidate features are bundled in NATIVE-03 but have different cost:

1. **AST-level clones** (`clone/block-dup` deep variant): compare normalized AST
   subtrees across files, not token windows. Moderate cost: needs tree-sitter
   grammars for the languages we already scan.
2. **Deep Type Graph** (`arch/type-tangle`, `arch/field-leak`, `arch/shallow-module`):
   cross-file type resolution. High cost: needs a real resolver per language,
   handling of incomplete/incorrect types, and careful false-positive control.

Recommendation: implement AST clones first (bounded, measurable), treat the
type graph as a separate decision after clone acceptance data exists. The type
graph without good precision will produce noise that erodes trust in the gate.

## Supported languages (proposal)

Phase 1: TypeScript/TSX and JavaScript only — they cover the repo's own
detector code and the majority of agent-generated slop surfaces. Python and
Rust are explicitly out of scope for phase 1; a grammar without a resolver
buys nothing for type rules.

## Resolution and imports

- Module resolution: relative imports plus `tsconfig.json` `paths`/`baseUrl`.
  Node builtins and unresolvable specifiers produce a diagnostic, never a guess.
- Type information: syntactic only in phase 1 — no `tsc` invocation, no
  type-checker dependency. "Type graph" means import/export edges plus
  declared type annotations, not inferred types.
- External packages: recorded as boundary nodes; rules must not traverse into
  `node_modules` or report findings inside dependencies.

## Diagnostics contract

Every skipped or degraded analysis emits a bounded diagnostic
(`typegraph/partial`, `clone/parse-error`) with file:line, so a user can tell
"no findings" from "analysis did not run". Findings are fail-closed: parse
errors in a file produce a diagnostic, not silence.

## Budgets

- Time: full-repo analysis must finish within 2 s on a 2,000-file TS repo
  (warm), matching the M3 target in `docs/RUST_MIGRATION.md`.
- Memory: hard cap 512 MiB RSS for the analysis pass; exceeding it aborts with
  a diagnostic, not an OOM kill.
- Incremental: reuse Cargo's fingerprinting where possible; cache keyed by
  file content hash + grammar version.

## Measurable acceptance cases

Positive (must flag):
- Two files with the same function body modulo identifier names → clone finding.
- File A exports type `User`; file B imports it and leaks `User` into a public
  signature across a declared layer boundary → `field-leak` finding.
- Import cycle across a configured layer boundary → `type-tangle` finding.

Negative (must not flag):
- Same logic with different control flow or different types → no clone.
- Type used only inside its own module → no leak.
- `import type` edges do not create runtime coupling findings.
- Generated files (`gen-*` outputs listed in `docs/generator-manifest.json`)
  are excluded by default.

## Dependencies

- `tree-sitter` + TypeScript/TSX grammars (crates.io; license check required —
  tree-sitter is MIT, grammars vary).
- No `oxc_resolver` in phase 1: syntactic import resolution covers the
  acceptance cases; revisit if real repos need package.json `exports` maps.
- `rayon` for parallel file parsing only if the 2 s budget is missed serially.

## Open questions for the decision

- Is syntactic-only type info enough for `field-leak` precision, or does the
  rule need real inference (which would mean bundling `tsc` or `tsgo`)?
- Clone threshold: reuse `cloneMinLines` config or a separate AST-node budget?
- Does the JS engine need parity, or is this native-only with `--harness`
  reporting a `native-only` marker (precedent: other native gaps)?
