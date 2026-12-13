# Quality corpus (QUAL-01)

A labeled corpus for measuring detector agreement: per-rule TP/FP/FN/TN with
precision, recall and false-positive rate, split into train/holdout. It covers
comment rules and the prose layer.

## Run

```
node tests/quality-corpus/mine.mjs          # optional: rebuild mined.json from git history
node tests/quality-corpus/extract-real.mjs  # mined.json -> real-positives/real-negatives.json
node tests/quality-corpus/extract-prose-negatives.mjs  # network refresh of pinned pre-2022 prose
node tests/quality-corpus/extract-diverse-negatives.mjs # network refresh of diverse pre-2022 prose
node tests/quality-corpus/build-corpus.mjs  # merge fragments + synthetic.mjs -> corpus.json
node tests/quality-corpus/score.mjs         # report comment and prose metrics
node tests/quality-corpus/score-prose.mjs   # prose report: rules, splits, rhythm and diverse negatives
node tests/quality-corpus/extract-external-validation.mjs  # network refresh of compact RAID/HC3 sample
node tests/quality-corpus/score-external.mjs --write       # external validation measurement
node tests/quality-corpus/build-corpus.mjs --check  # corpus.json in sync with sources
node tests/quality-corpus/score.mjs --check         # comment-corpus gate
node tests/quality-corpus/score-prose.mjs --check   # prose regression gate
```

`corpus.json` is committed; the `real-*.json` fragments, `prose-*.json`
fragments and `synthetic.mjs` are its sources. `mined.json` (~3 MB) is
regenerable and not committed. `extract-real.mjs` needs `mined.json`, so run
`mine.mjs` first when rebuilding the comment corpus.

## Corpus format

Comment entry: `{id, file, lines, rule, label, split, provenance, note?, diff?, options?}`.
`file` selects the comment profile via `profileFor`; `lines` is the whole
small file fed to `detectCommentSlop`. `label` is `"slop"` (rule should fire)
or `"clean"` (rule should stay silent) and applies **only to the named rule** —
other rules may legitimately fire. `diff: true` runs diff-mode;
`options.ticketPattern` enables the otherwise inert `vend/ticket-ref`.

Prose entry: `{id, kind: "prose", file, lines, labels, patterns?, lang, register, prose?, split, provenance, note?}`.
`labels` maps prose rule ids to `"slop"` or `"clean"`, so one document can
carry independent expectations for several rules. Labels are context-sensitive:
`prose/pr-slop` is labeled only for PR-body or commit-message entries, rhythm
is labeled only where rhythm analysis is enabled, and the RU density rules are
labeled primarily on Russian prose. `patterns` records the finer-grained slop
patterns the author intentionally included; it is documentation, not detector
input. `prose` passes `prBody`, `commitMsg`, `rhythm` and `protectTerms` to
`checkProseText`. `build-corpus.mjs` derives `prose/ai-aggregate` labels from
provenance because that rule scores document-level AI likelihood: every
author-generated AI prose document is positive and every pinned pre-2022 human
document is negative.

`split` is `"train"` or `"holdout"`, assigned deterministically by
`build-corpus.mjs`. Comment entries are split every third entry per rule;
prose documents are split every third document so multi-rule labels stay
together.

## Split discipline

`score-prose.mjs` reports the non-holdout portion as `dev`; in `corpus.json`
that portion keeps the legacy value `train`. Use dev metrics when choosing
patterns, weights or thresholds. Treat holdout metrics as a final regression
check rather than a tuning loop. If a holdout case motivates a detector change,
disclose that boundary break in the commit or corpus documentation. Because
assignment is positional, corpus expansion can move examples between dev and
holdout; the split is a regression discipline, not a preserved blind benchmark.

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
- `author-generated-ai` — AI-written prose positive composed for this corpus in
  README, docs, blog, PR-description and commit-message registers. These are
  real model-written samples, but they are not collected production documents.
- `git-pre2022:<repo>@<commit>:<path>` — extracted from a pinned pre-2022 tag
  of a bench-cohort repository. The date makes AI authorship unlikely enough
  for use as a human-prose negative, though provenance is not authorship proof.
  The normal bench SHAs are late-2024 snapshots, so the prose extractor uses
  older tags in the same repositories rather than the bench SHAs themselves.
- `wikimedia-pre2022:ru.wikipedia.org@<revision>:<title>` — Russian reference
  prose from a pinned revision no later than 2021.
- `github-pre2022:<repo>#<issue>:issue-body` — a pinned pre-2022 GitHub issue
  body used as conversational human prose.
- `external:raid-train:<id>` — a compact stratified sample from RAID train
  (`liamdugan/raid`, MIT), attack=`none`, fetched through the Hugging Face
  dataset-viewer API. The committed 514-document external corpus also uses HC3.
- `external:hc3:<domain>:<line>:<cohort>` — English human/ChatGPT comparison
  answers from `Hello-SimpleAI/HC3` (CC-BY-SA-4.0). Extraction keeps only the
  sampled answers, not the multi-megabyte source JSONL files.

Two committed files are labeled `clean` for `vend/bidi-controls` on purpose:
`\u`-escape or char-class text inside string literals (a fixture generator and
a Kotlin regex) — suspected false positives kept as probes.

## Prose coverage

Current prose corpus: **151 documents** — **87 AI positives** (41 EN, 46 RU)
and **64 human negatives** (48 documentation excerpts, 16 commit messages).
Positive registers cover README sections, documentation paragraphs, blog-like
text, PR descriptions and commit messages. Negative documentation comes from
Express, Flask, Gin, Tokio, Redis and Vue pre-2022 documentation; negative
commit messages come from the same pinned repository histories.

## Measured prose baseline (Node engine)

Baseline artifact: `prose-baseline.json`, generated from the committed Node
detector. These numbers are a measured baseline, **not a target**.

| rule | TP | FN | FP | TN | precision | recall | FPR |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| prose/ai-aggregate | 59 | 28 | 0 | 64 | 100.0% | 67.8% | 0.0% |
| prose/ai-density | 30 | 0 | 0 | 113 | 100.0% | 100.0% | 0.0% |
| prose/ai-fingerprint | 7 | 0 | 0 | 144 | 100.0% | 100.0% | 0.0% |
| prose/ai-rhetoric | 53 | 2 | 0 | 96 | 100.0% | 96.4% | 0.0% |
| prose/chat-artifact | 5 | 0 | 0 | 146 | 100.0% | 100.0% | 0.0% |
| prose/diff-anchored-doc | 10 | 0 | 0 | 141 | 100.0% | 100.0% | 0.0% |
| prose/noun-chain | 4 | 0 | 0 | 36 | 100.0% | 100.0% | 0.0% |
| prose/pr-slop | 16 | 0 | 0 | 16 | 100.0% | 100.0% | 0.0% |
| prose/rhythm-monotony | 16 | 0 | 1 | 80 | 94.1% | 100.0% | 1.2% |

Rhythm-signal separation, lower values treated as AI-like:

| signal | AI-all mean | AI-slop mean | human mean | AUC all-AI vs human | AUC rhythm-slop vs human |
| --- | ---: | ---: | ---: | ---: | ---: |
| sentence-length CV | 0.187 | 0.074 | 0.454 | 0.930 | 1.000 |
| MATTR-50 | 0.727 | 0.545 | 0.773 | 0.519 | 1.000 |
| DEFLATE ratio | 0.346 | 0.074 | 0.503 | 0.680 | 1.000 |

The perfect rhythm-slop AUC is an artifact of the intentionally repetitive
positive batch. The more informative all-AI comparison is weaker: MATTR is
essentially random (0.519), DEFLATE is modest (0.714), and CV looks strong but
is inflated by templated positive generation. One human Gin README excerpt is
a rhythm false positive.

## Aggregate prose scoring calibration

`prose/ai-aggregate` is document scoring rather than a single hard pattern.
Distinct construct signals (rhetoric tags, density-construct presence even below
the hard density threshold, repeated hype lexis, and RU noun chains) receive
saturating weights `sum(1/sqrt(rank))`. Low sentence-length CV and low MATTR-50
add 0.5 each, but a finding requires at least one construct signal; stylometry
alone cannot cross the threshold.

Calibrated threshold: **1.50**. Score distributions on the committed corpus:

| cohort | 0.00 | 1.00 | 1.50 | 1.71 | 2.21 | 2.28 | 2.78 | 3.23 | 3.28 | 3.64 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| AI positives (n=87) | 27 | 1 | 8 | 8 | 2 | 6 | 10 | 16 | 8 | 1 |
| human negatives (n=64) | 63 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

At threshold 1.50 the corpus result is TP=59, FN=28, FP=0, TN=64. The only
nonzero human score is 1.00 (one `not just ... but` occurrence in the Redis
README), so the threshold leaves a 0.50 margin above the measured human maximum.
The 28 FN are mostly documents written to exercise a different single mechanism
(PR filler, chat residue, fingerprints, or diff anchoring), not independent
co-occurring prose rhetoric. The measured lexical-density tier added three
aggregate true positives (`prose-pos-en-007`, `prose-pos-en-011`, and
`prose-pos-en-density-001`) without adding a human false positive.

Density families are weighted evidence in the aggregate, not binary presence:
an occurrence contributes the lesser of its normalized rate intensity, its count
intensity against the three-occurrence floor, and a 1.25 cap. Ranked diminishing
returns are applied to weights, so one weak `moreover` or `является` cannot
count as a full construct, while repetition can strengthen the same family to
1.25x. This intentionally trades some provenance-label aggregate coverage for
correct rejection of ordinary technical prose containing isolated connectives.

Aggregate sentence-cadence uniformity uses the same 150-word minimum as the
direct rhythm check. Shorter documents are too sensitive to sentence-count
quantization: a deliberately uniform 72-word sample otherwise reaches CV=0 from
only eight sentences. The 0.5 uniformity weight remains a valid corroborator at
the 1.50 threshold when a construct is present; uniformity never fires the
aggregate rule by itself, and the word minimum prevents small-sample uniformity
from being decisive.

Typography is normalized only inside the masked matching copy: curly apostrophes
become straight apostrophes, smart double quotes become straight quotes before
quote blanking, and figure/horizontal dashes become em dashes. Original lines and
line numbers are unchanged. En dash, em dash, and double-hyphen alternates were
already explicit in punctuation-sensitive constructs; quote normalization can
only reduce hits inside quotation marks, while apostrophe normalization closes
the `It’s`/`it's` evasion without altering human-visible reporting.

Soft-wrapped plain Markdown paragraphs are joined with spaces for construct and
density matching, while findings are reported at the first physical line of the
matched construct. Blank lines, headings, tables, fences, lists, and blockquotes
remain boundaries; list continuations are therefore still outside the hard-wrap
scope. This deliberately covers ordinary paragraph wrapping without turning
independent list items or unrelated blocks into one logical sentence.

EN density design measurement: `it is worth noting that` remains a binary
rhetoric hit because the corpus has 11 positive occurrences and zero human hits;
density gating would only lose recall. The hard `not just X, but Y` form has a
measured human-negative occurrence, so it is density-gated rather than binary.
Sentence-opening `moreover/furthermore/additionally` and broad `in today's` are
weak connectives and are also density-gated. Rejected measured folklore:
em-dash density (stale), typographic quotes, and lexical `delve`/`tapestry`
tells (trained out); `rather than` is too common in human technical writing.

Lexical staleness audit on the committed masked prose corpus: `delve`,
`tapestry`, `testament`, the `let's delve into` alternation and the
`stands as a testament to` alternation all have zero hits in both the 87 AI
positives and the 64 human negatives. They therefore contribute no measured
recall. Current external evidence classifies the three lexical items as
retired for current models; they remain visible with `lifecycle: "retired"`
metadata but do not count in the active lexical-density tier. Legacy
binary/meta/comment patterns are left in place until their owning layers are
re-measured. Staccato short-sentence cadence is likewise absent from the
detector and remains rejected because the measured effect points in the human
direction.

Measured lexical-density design: the active tier has 29 validated entries
(15 core, 14 support). It counts distinct entries once per document and fires
only at 30+ words, at least three distinct entries, and at least three distinct
entries per 200 words. The lexical component fires in 17 of 87 AI documents and
zero of 64 human negatives. Firing AI positives span 6.78-15.05 distinct terms
per 200 words; the repetitive cadence batch has three sparse terms in 386 words
(1.55 per 200) and stays below threshold. No human negative contains more than
one distinct active term. The threshold therefore keeps roughly twofold margin
above the sparse-AI cluster and below the weakest validated positive cluster.
Counting distinct terms rather than occurrences also prevents repetition of one
ordinary word from qualifying.

The direct `prose/ai-density` TP increase from 14 to 30 is corpus-label
completion: sixteen pre-existing EN buzzword-density documents were previously
unlabeled for the rule. The lexical tier does fire those documents, but the old
unlabeled baseline cannot measure that as a recall delta. The detector delta
attributable to the lexical tier is the three additional aggregate true
positives described above.

Current hype-inventory corpus incidence (AI documents/hits, human
documents/hits): `seamless` 8/8 vs 0/0, `robust` 10/10 vs 0/0,
`comprehensive` 27/35 vs 0/0, `streamlined` 5/5 vs 0/0, `elevate` 4/4 vs
0/0, `effortless` 8/8 vs 0/0, `empower` 4/4 vs 1/1, and `leverage` 4/4 vs
1/1. `cutting-edge` and `game-changer` are 0/0 in both cohorts, so they are
legacy-unmeasured rather than validated active lexical evidence. The isolated
human `empower`/`leverage` hits are why single-word binary detection is
rejected; only distinct-term density or co-occurrence is admissible for this
class. The source ratios, tier assignments and rejected candidates are recorded in
`lexicon-evidence.md`.

## CI gate

`score.mjs --check` exits nonzero when comment totals regress past pinned
thresholds: **FN must stay 0** and **FP must stay ≤ 8**. The prose gate is
separate: `score-prose.mjs --check` compares per-rule FN/FP against
`prose-baseline.json` and fails only on regression. Lower FN or FP is allowed,
so the baseline is not a target and improving a rule does not require a
baseline edit. Both gates run in `.github/workflows/slop.yml`;
`build-corpus.mjs --check` additionally fails when `corpus.json` drifts from
its sources. Raising the comment threshold requires editing
`MAX_COMMENT_FN`/`MAX_COMMENT_FP` in `score.mjs` and updating this file in the
same commit.

## Refresh procedure

1. Edit `prose-positives.json` manually. Keep `patterns` specific and label
   every prose rule that is meaningful in the entry context.
2. Refresh human negatives with `node tests/quality-corpus/extract-prose-negatives.mjs`.
   This uses the GitHub API and raw pinned content, so run it manually rather
   than in CI. Review the diff for bad extraction chunks and license-sensitive
   content before committing.
3. Run `node tests/quality-corpus/build-corpus.mjs`, inspect the split counts,
   then run both scorers without `--check` and review disagreements.
4. Regenerate the prose baseline only after intended detector or corpus
   changes are committed: use a clean checkout or clean archive of `HEAD`, run
   `node tests/quality-corpus/score-prose.mjs --write` there, copy back
   `prose-baseline.json`, and record material baseline changes in the commit
   body or README.
5. Run `build-corpus.mjs --check`, `score.mjs --check` and
   `score-prose.mjs --check` before committing.

## Methodology limits

- Not a random sample of production code or prose. Precision/recall/FPR measure
  agreement with the author's labels, not production rates.
- AI positives were written for the corpus. They are model-written but not
  observed in the wild; registers and pattern frequencies are curator-chosen.
- Rhythm positives include deliberately uniform generated text. That is useful
  for recall but inflates separation quality; do not read the perfect AUC as
  evidence that rhythm separates real AI prose from human prose.
- Rule-level TN counts mix human negatives with AI-written documents that are
  negative for that particular rule. FPR is therefore a specificity measure on
  the labeled corpus, not a pure human-text false-positive rate.
- Human negatives are English-heavy. Russian human-prose negatives are absent,
  so RU density/noun-chain false-positive rates are not meaningfully measured.
- Pre-2022 provenance is a strong practical guarantee for these pinned texts,
  but it is still provenance metadata rather than direct authorship evidence.
- PR negative coverage uses real commit messages, not historical PR bodies;
  unverified-test and template-placeholder precision may differ in real PRs.
- Aggregate-rule labels measure provenance separation, not a proof that every
  AI positive contains the same construct mixture; its recall is therefore a
  coverage measure for composite prose signals.
- Borderline labels are marked in `note`; disagreements are printed, not hidden.
- The comment corpus covers L1 comment rules; prose entries cover only the
  prose layer. Hooks, config, diff routing, native parity and other layers need
  their own oracles.
