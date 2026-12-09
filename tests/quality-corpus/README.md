# Quality corpus (QUAL-01)

A labeled corpus for measuring detector agreement: per-rule TP/FP/FN/TN with
precision, recall and false-positive rate, split into train/holdout.

## Run

```
node tests/quality-corpus/mine.mjs          # optional: rebuild mined.json from git history
node tests/quality-corpus/extract-real.mjs  # mined.json -> real-positives/real-negatives.json
node tests/quality-corpus/build-corpus.mjs  # merge fragments + synthetic.mjs -> corpus.json
node tests/quality-corpus/score.mjs         # report metrics
node tests/quality-corpus/build-corpus.mjs --check  # corpus.json in sync with sources
node tests/quality-corpus/score.mjs --check       # gate: see thresholds below
```

`corpus.json` is committed; the `real-*.json` fragments and `synthetic.mjs`
are its sources. `mined.json` (~3 MB) is regenerable and not committed.
`extract-real.mjs` needs `mined.json`, so run `mine.mjs` first when rebuilding.

## Corpus format

Each entry: `{id, file, lines, rule, label, split, provenance, note?, diff?, options?}`.
`file` selects the comment profile via `profileFor`; `lines` is the whole
small file fed to `detectCommentSlop`. `label` is `"slop"` (rule should fire)
or `"clean"` (rule should stay silent) and applies **only to the named rule** —
other rules may legitimately fire. `diff: true` runs diff-mode;
`options.ticketPattern` enables the otherwise inert `vend/ticket-ref`.
`split` is `"train"` or `"holdout"`, assigned deterministically by
`build-corpus.mjs` (every third entry per rule, sorted by id).

## Provenance

- `git:<commit>:<path>` — a committed file version in this repo's own history.
  Positives are real detector findings on agent-written code; negatives are
  committed files with zero findings probing that clean code stays silent.
  Vendored trees (`vendor/`, `third_party`) are excluded.
- `audit:<date>:<basename>` — first line of a real agent comment blocked by the
  pre-tool gate (`~/.config/opencode/logs/comment-gate.jsonl`), repeated three
  times to rebuild the comment run (same trick as `detbench-corpus.json`).
  The audit record truncates finding text, so only `multi-line-comment` is
  recoverable; `long-comment` audit hits are exactly at the truncation length
  and cannot reproduce.
- `synthetic` — hand-written entries covering rules and languages the real
  sources do not reach.

Two committed files are labeled `clean` for `vend/bidi-controls` on purpose:
`\u`-escape or char-class text inside string literals (a fixture generator and
a Kotlin regex) — suspected false positives kept as probes.

## Measured results (this corpus, Node engine)

241 entries: 128 slop / 113 clean; 40 rules; 22 file extensions.
Provenance mix: 31 git, 16 audit, 119 synthetic.
Overall: TP=86 FN=0 FP=6 TN=74 — precision 93.5%, recall 100%, FPR 7.5%.
Per-rule and per-split tables: `node tests/quality-corpus/score.mjs`.

## CI gate

`score.mjs --check` exits nonzero when the totals regress past pinned
thresholds: **FN must stay 0** (any missed positive fails — recall is pinned
at 100%) and **FP must stay ≤ 8** (baseline is 6; headroom of 2 absorbs
label-borderline churn without hiding a real FP regression — FPR ≤ 10% on the
80 clean entries). Both `--check` modes run in `.github/workflows/slop.yml`;
`build-corpus.mjs --check` additionally fails when `corpus.json` drifts from
its sources. Raising a threshold requires editing `MAX_FN`/`MAX_FP` in
`score.mjs` and updating the baseline numbers above in the same commit.

## Methodology limits

- Not a random sample of production code. Most positives are synthetic or
  detector-confirmed findings; precision/recall/FPR measure agreement with
  the author's labels, not production rates.
- This repo dogfoods the gate, so its own history holds little committed slop
  (8 unique findings, all `multi-line-comment` plus 2 suspected bidi FPs).
  The pre-tool audit log is the richer real-agent source but truncates text.
- Borderline labels are marked in `note`; disagreements are printed, not gated.
- The corpus covers the L1 comment rules only; it does not exercise diff,
  hooks, config or other layers.
