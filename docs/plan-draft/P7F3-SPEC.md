# P7F3-SPEC — goLogBlockDocumented meaningless-comment leniency (QUEUED)

## Status

Queued for the wave that owns `integrity/checks.mjs` / `reward.mjs`. Found in hostile-review round 2
of `integrity/go-log-and-continue`; NOT fixed in the round-2 go-log-continue wave because
`goLogBlockDocumented` lives in `skill/scripts/src/integrity/checks.mjs`, which a parallel wave owns.

## Finding

`goLogBlockDocumented(lines, kinds, openIdx, closeIdx, profile)` (checks.mjs, ~line 320) treats ANY
non-empty comment adjacent to or inside the block as documentation: `nonEmptyComment` only checks
that the comment has any alphanumeric content at all. A meaningless one-character comment
(`// x`, `// a`) suppresses the finding — the documentation escape hatch costs nothing, so the
anti-gaming property of the rule (documented best-effort must carry a reason) is void.

Gaming example that currently suppresses:

```go
err := flush()
if err != nil {
    // x
    log.Println(err)
}
```

## Spec

1. Reuse the weak-reason machinery: `reasonIsWeak` / `PLACEHOLDER_REASON_TOKENS` in
   `src/layers/shared/suppression.mjs` already grade suppression-directive reasons. Apply the same
   grading (or a shared extraction of it) to justification comments: a comment whose alphanumeric
   payload is below the minimum length OR consists entirely of placeholder tokens does not count
   as documentation.
2. Threshold calibration: legitimate one-liners like `// flush is best effort: tx already committed`
   pass on length alone. Single-token comments (`// x`, `// best-effort`, `// intentional`) fail:
   too short or placeholder-only. `best-effort`/`intentional`/`deliberate` should be added to the
   grading input ONLY for this callsite if they are too aggressive for the directive pathway —
   keep the two dictionaries separate; do not weaken `reasonIsWeak` for directives.
3. Scope: `goLogBlockDocumented` is used only by the go-log-and-continue callsite today. If other
   integrity rules adopt the same documentation callback, each adoptee decides separately.
4. Tests: extend `selftest/checks/p7-error-handling.mjs` — `// x` inside block becomes POSITIVE
   (flagged), justification with concrete reason stays NEGATIVE.
5. TECH_DEBT: record the leniency window (round-2 ship to P7F3 ship) as accepted residual in the
   P7 section when landing.

## Non-goals

- No NLP/semantic verification of the reason — friction design, same as suppression reasons.
- Do not touch the suppression-directive pathway itself.
