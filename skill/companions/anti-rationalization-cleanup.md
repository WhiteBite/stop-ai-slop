---
name: stop-ai-slop-anti-rationalization
description: Anti-rationalization table and safe-cleanup discipline for technical-debt work, refactors and failing quality gates under the stop-ai-slop policy.
---

# Companion Skill: Anti-Rationalization & Safe Cleanup

Use this module when cleaning technical debt, refactoring legacy code, or resolving failing quality gates.

## Anti-Rationalization Table

| Common Excuse | Reality | Required Action |
| --- | --- | --- |
| "I will add `.skip` now and re-enable it later." | Skipped tests silently rot and hide regressions. | Fix the root cause or ask the user. |
| "An empty `catch {}` prevents a crash." | Swallowing errors hides corruption and breaks observability. | Handle the specific error or propagate it. |
| "One `eslint-disable` line saves time." | Blanket suppressions mask future defects on that line. | Fix the code or use a narrow, justified rule id. |
| "The tests passed before my tiny final tweak." | A 1-line edit can break runtime behavior. | Re-run `--verify --cmd` after the final edit. |
| "I can rename/reorganize nearby unrelated code too." | Unrequested churn inflates diffs and breaks review focus. | Keep edits strictly scoped to the task. |
| "The comment just explains the diff nicely." | Diff history belongs in commits, not source comments. | Delete diff narration; keep at most one line of WHY. |

## Three Iron Rules of Safe Cleanup

1. **Behavior stays identical.** Unless the user explicitly asked to change behavior, verify equivalence with tests or `stop-ai-slop --diff-test`.
2. **No tests = report only.** If a legacy module has zero executable tests covering the lines you want to refactor, write characterization tests first or stop at a findings report.
3. **One pattern class per commit.** Never mix mechanical formatting, dead-code deletion, and logic refactors in a single commit. Run `--harness` and `--verify --cmd` between passes.
