# AGENTS.md — instructions for AI coding agents

Tech debt ledger and session handoff live in `docs/TECH_DEBT.md`: read it first when resuming work (release procedure, deferred/rejected backlog, detector limitations, semantics that break easily, parallel-session discipline).

## Comment policy (dogfooded)

This repo enforces its own comment-slop gate. Every commit MUST pass:

```
node skill/scripts/scan.mjs --staged
```

Before committing, also run the detector self-test to confirm the scanner is healthy:

```
node skill/scripts/scan.mjs --self-test
```

The gate must stay green. Do not disable it.

### The rule

One-line comments only. A comment must state a non-obvious external constraint, invariant, or workaround. Changelogs live in commits, not code. No multi-line narrative, no "was / became" markers, no banner dividers, no step-numbered filler. JSDoc/docstring for public API contracts is allowed; restating the signature inside them is not.

### Single source of truth

All detection rules are defined in one place: `const RULES` in `skill/scripts/src/rules.mjs` (re-exported by the `skill/scripts/scan.mjs` facade). Everything else (OpenCode plugin, pre-commit hook, Claude Code hooks, GitHub Action, GitLab CI template, MCP server) only consumes this table. To add or change a rule, edit that table and update the sabotage fixture in `--self-test` fixtures.

## Commit messages

Imperative mood, one-line subject <= 100 characters. Body only when the subject does not explain WHY. Maximum three body lines. No emoji, no Co-Authored-By trailers, no "Generated with" footers.

## Adding a language profile

New language = one row in the profile table (`EXT_PROFILE`/`FILENAME_PROFILE`) inside `skill/scripts/src/profiles.mjs`. That is all.

## Suppression directives

Use `// stop-ai-slop-ignore-next-line [rule-id]`, `// stop-ai-slop-ignore-line [rule-id]`, or `// stop-ai-slop-ignore-file` (after `--` give a reason). Self-suppression in the same diff as the suppressed code is flagged by `vend/self-suppression`.

## Co-ship gate (detector vs baseline)

A changeset must not touch both detector-semantics files (`skill/scripts/src/{markers,detect,rules,profiles,generated}.mjs`) and baseline-semantics (`skill/scripts/src/baseline.mjs`): if both move at once, a masking regression cannot be attributed (`docs/TECH_DEBT.md`). CI runs on PRs:

```
node skill/scripts/check-coship.mjs --diff origin/<base>
```

Escape hatch: `--allow-coship "<reason>"` — the reason is printed in the output.

## When a part of this repository should be removed

Every component exists to prevent a failure mode; when the mode disappears, the component goes.

| Part | Exists because | Remove when |
| --- | --- | --- |
| Marker dictionaries (`RULES`, `src/markers.mjs`) | models repeat a small set of comment patterns | the lists stop matching new model output: detbench misses grow while the bench cohort stays flat |
| Write-time gate (`plugin/comment-gate.ts`, `--pre-tool`) | most slop lands through agent edits; blocking at write time beats catching it at commit | OpenCode or Claude Code ship native comment gating |
| Fingerprinted baseline | legacy repos carry grandfathered slop | full scans go green on the target repos without masking |
| `--bench` cohort | FP regressions on rule changes are invisible without a pinned human corpus | rule semantics freeze or the detector retires |
| `--detbench` corpus | recall regressions on real agent slop are invisible without a pinned positive corpus | the audit log stops producing new shapes across refreshes |
| detekt/Kotlin port | Kotlin projects need the same gate at build time | no Kotlin consumers or parity maintenance exceeds its use |
| MCP server (`--mcp`) | pull-mode clients (Cursor, Zed, JetBrains) cannot run hooks | the hook surfaces cover every target client |

## Discoverability (RDK)

- On-demand only: run these when the user explicitly asks; never proactively.
- `npm run rdk:audit` — Discoverability Score 0-100 and findings; read-only.
- `npm run rdk:fix` — preview safe autofixes; `npm run rdk:fix -- --apply` writes them.
- The rdk-audit workflow fails pull requests below `vars.RDK_MIN_SCORE`.