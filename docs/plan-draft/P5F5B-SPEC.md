# P5F5B SPEC — multiline block coverage directives + chat-leak lexicon alignment

Status: spec-only, queued for the integrity-owning wave. Authored in the round-3
hostile-review fix wave (profiles/markers/prose scope); implementation touches
`src/integrity/checks.mjs`, `src/integrity/reward.mjs` and generated artifacts,
which are OUT OF SCOPE for the authoring wave. Findings verified against the
round-3 tree on 2026-12.

## (6) Multiline block-comment coverage directives evade line-local matching

### Reproducer

```js
/* istanbul
   ignore next */
const secretBranch = () => {...}
```

### Why it is a live suppression, not a theoretical one

`ast-v8-to-istanbul` (the remapping engine inside Vitest's v8 coverage provider)
reads coverage hints from the parsed comment token, not from physical lines. A
`/* */` block comment is ONE token regardless of interior newlines, and the
hint regex upstream uses `\s+` between keyword and hint, so the newline (and the
alignment whitespace) inside the block comment satisfies it. The file above is
genuinely excluded from coverage measurement in any Vitest v8-provider repo.

### Why the scanner misses it

`LINT_SUPPRESS_COMMENT_RES` entries in `src/integrity/checks.mjs` (the
`istanbul|v8|c8|node:coverage` row at ~line 54) are tested line-locally against
each physical line. Line 1 carries `istanbul` but no `ignore next`; line 2
carries `ignore next` but no keyword. Neither line matches, so no
`integrity/lint-suppress`-family finding fires even though the directive is
active upstream. Same evasion applies to the other suppression regexes in the
table when written as multi-line block comments (`eslint-disable` is line-scoped
upstream so it is unaffected; coverage hints are the exposed family because
upstream parses them token-wise).

### Required change

Reconstruct whole-comment tokens before coverage-directive matching:

1. In the integrity scan loop, track block-comment state (the canonical
   classifier `makeClassify` in `src/profiles.mjs` already computes it — the
   `blockClose` continuation lines are exactly the interior of a `/* */` token).
2. Buffer a block comment's physical lines from opener to closer into one
   logical token; collapse interior whitespace runs (including newlines and the
   `*` continuation margins) to single spaces, mirroring how upstream `\s+`
   sees the token.
3. Test `LINT_SUPPRESS_COMMENT_RES` against the reconstructed token in addition
   to the per-line test (per-line must stay: single-line suppressions dominate
   the corpus and their line attribution is exact).
4. Attribute a reconstructed-token hit at the FIRST physical line of the block
   comment; reason string should note `multiline-block`.
5. Scope the reconstruction to coverage-keyword rows only if the cost matters —
   a simpler implementation may test the whole LINT_SUPPRESS_COMMENT_RES table
   against the token; probe for FP movement on `//`-style prefixes inside block
   prose before deciding.
6. Cap the buffered block length (e.g. 50 lines) so a megabyte license header
   is not retained; a cap overflow falls back to line-local behavior.

### Probe matrix (both directions required in implementation)

- positive: `/* istanbul\nignore next */`, `/* v8 ignore\n  file */`,
  `/* c8\nignore start */` with `*` margins and without
- negative: license headers mentioning istanbul in prose, `/*
  istanbul ignore next` unclosed (no suppression upstream — EOF-terminated
  block IS a token upstream, decide and document), `// istanbul` split across
  two `//` lines (NOT a suppression upstream — line comments are separate
  tokens — must stay negative)

## (7) Chat-leak lexicon drift vs vend chat-preamble

### Verified divergence (round-3 tree)

Vend comment-side rule `AI_CHAT_PREAMBLE` (`src/markers.mjs`):
`here's the (updated|fixed|complete|full|corrected|revised|final)
(code|implementation|version|file|solution|function|class)`, matched against
typography-normalized text (`normalizeTypography` folds `‘’ʼ＇` to `'`).

Integrity code-line rule `CHAT_PREAMBLE_RE` (`src/integrity/reward.mjs` line 7):
`here's the (updated|refactored|complete|modified|fixed)
(code|file|implementation)` — missing `corrected`, `revised`, `final`, `full`
adjectives and `version`, `solution`, `function`, `class` nouns that the vend
side treats as the same construct; matched against RAW text with `['’]`
apostrophe classes only.

Consequences:

- `Here's the corrected implementation` on a bare code line (no comment
  marker — the classic paste-into-editor leak) is invisible to the integrity
  layer while the comment-marked twin is flagged by vend. The code-line form is
  the higher-severity leak (it breaks compilation); the narrower lexicon sits
  on the wrong side of the pair.
- `We've updated the file to ...` misses entirely: the alternation covers
  `i(?:'ve| have)` only. Plural-pronoun forms (`we've`, `we have`) are the same
  chat artifact with a different pronoun.
- `'`+U+02BC (`ʼ`) and U+FF07 (`＇`) apostrophes evade: `hereʼs the fixed code`
  pasted into a code line is invisible. The vend side cannot be evaded this way
  because it matches normalized text — spec comments name the full apostrophe
  set but the integrity implementation is narrower than its own spec.

### Required change — pick one, document the boundary either way

Option A (align): extend `CHAT_PREAMBLE_RE` to the vend adjective/noun set,
add the `we(?:'ve| have)` pronoun branch, and match against
`normalizeTypography(raw)` instead of `raw` (import from `src/markers.mjs` —
it is a 1:1 char substitution, so offsets survive and no separate position
mapping is needed). This makes the integrity rule a strict superset of the
vend construct adapted to bare code lines, which matches the existing comment
on the vend side («the code-line form is integrity/chat-leak territory»).

Option B (documented boundary): if the narrower integrity lexicon is
intentional (e.g. `corrected/revised/final` judged too FP-prone on bare code
lines), record the boundary in `docs/TECH_DEBT.md` with the FP evidence, and
fix only the demonstrable bugs: the `we've` pronoun gap and the apostrophe
coverage, which are spec-named but implemented narrower.

Either way: add oracle fixtures pairing each vend-positive comment form with
its bare-code-line twin, plus negative controls (`corrected` as a plain verb in
a normal sentence, e.g. `values are corrected for drift` must stay clean).
