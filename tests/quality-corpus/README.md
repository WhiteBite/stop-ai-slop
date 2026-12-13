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

Current prose corpus: **185 documents** — **87 AI positives** (41 EN, 46 RU)
and **98 human negatives** (88 EN, 10 RU). Positive registers cover README
sections, documentation paragraphs, blog-like text, PR descriptions and commit
messages. Negative registers cover documentation, README files, commit
messages, international project documentation, marketing pages, tutorials,
Russian reference prose and GitHub issue bodies.

The diverse-negative batch contributes 34 pre-2022 documents: 7 international
project documentation excerpts, 8 marketing excerpts, 2 conversational tutorial
excerpts, 10 Russian reference excerpts and 7 issue bodies. Provenance makes AI
authorship unlikely; it is not direct authorship proof.

## External validation headline

`score-external.mjs` is the least circular prose measurement in this repository.
It evaluates only the composite `prose/ai-aggregate` rule on externally labeled
RAID train rows (`attack=none`) and HC3 English comparison answers. The RAID
extractor queries all eight train domains, but the Hugging Face dataset-viewer
filter API indexes only the first part of train. In the current conversion the
available rows cover abstracts, books, news and poetry; reviews, reddit, recipes
and wiki return zero rows although they exist in the full source dataset. HC3 is
QA-style ChatGPT-era text, and RAID is a detector benchmark rather than
documentation prose. Read recall here as a weak lower bound for this
repository's prose surface, not as a production recall estimate.

| slice | AI docs | human docs | TP | FN | FP | TN | recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| overall | 294 | 220 | 2 | 292 | 0 | 220 | 0.7% |
| RAID | 234 | 160 | 2 | 232 | 0 | 160 | 0.9% |
| HC3 | 60 | 60 | 0 | 60 | 0 | 60 | 0.0% |

Both composite alarms were correct RAID rows, so the 2/2 alarm count is not a
stable precision estimate. The useful precision evidence is narrower: no
composite alarm appeared in 220 externally labeled human documents. That is an
observed zero on a clustered benchmark sample, not proof that the production
false-positive rate is zero. Detailed rows are in
`external-validation-results.json`. Re-running the pinned extraction currently
reproduces the 514-document corpus byte-for-byte, but the live dataset-viewer
API is not an immutable mirror and future regeneration must review the diff.

## In-the-wild prose corpus

Three manually refreshed fragments form a separate non-oracle evaluation corpus;
they are not merged into `corpus.json` because their ground-truth semantics differ
from the per-construct regression corpus:

```
node tests/quality-corpus/collect-wild-artifacts.mjs  # artifact-positive public Markdown
node tests/quality-corpus/collect-wild-agent.mjs      # agent-authored PR bodies/commit messages
node tests/quality-corpus/collect-wild-probable.mjs   # circumstantial probable tier
node tests/quality-corpus/score-wild.mjs --write      # pinned measurement report
node tests/quality-corpus/score-wild.mjs --check      # validate pinned measurement artifacts
```

The committed report is a historical measurement pinned to detector commit
`f000a9ac2e08b895b38271c23bc1432a4e1db8ea`. To regenerate it exactly, run the
scorer in a clean archive of that commit with the wild-corpus files copied in;
running `--write` in a later working tree measures that later detector instead.
`--check` is therefore a structural artifact gate, not a detector regression
oracle.

The committed corpus has **81 documents**: **32 artifact-positive** public
Markdown excerpts, **28 agent-written** operational texts (26 PR bodies and 2
commit messages), and **21 probable-not-proven** README excerpts from post-2024
repositories with agent-tooling files. Artifact entries use pinned commit URLs
and visible provenance evidence: direct chat residue, repeated ChatGPT citation
artifacts, or self-referential AI-authorship claims. Agent entries use GitHub
App authorship. The probable tier is selected partly by measured slop signals,
so it is circular and never counted as ground truth.

Language coverage is 76 EN, 2 RU, and 3 other-language documents. Russian
artifact queries were run, but high-ranking artifact hits were mostly prompt or
anti-slop meta-documentation and were rejected; the two RU positives are Devin
PR bodies. CJK search hits are retained only as explicit `other`-language
composition data and excluded from the EN/RU recall subtotal.

The baseline-detector measurement is in `in-the-wild-report.md`; detailed rows
are in `in-the-wild-results.json`. Headline: at detector commit
`f000a9ac2e08b895b38271c23bc1432a4e1db8ea`, `prose/ai-aggregate` recall is
**0/60 (0.0%)** on proven in-the-wild positives, versus **55/87 (63.2%)**
document-level incidence on the author-generated caricature corpus. Agent
operational text is the cleanest sample and has **0/28** aggregate hits with no
rule hits at all. Artifact-tier direct-rule incidence is partly tautological
because artifacts were selection evidence.

## Internal prose corpus measurement

Baseline artifact: `prose-baseline.json`, generated from the committed Node
detector. These numbers are a measured baseline, **not a target**. Per-construct
rows measure agreement with labels that were written to exercise those
constructs; they validate the oracle and regression behavior, not independent
real-world detection. TN cells include AI-written documents that are negative
for the named construct, so the corpus FPR in scorer output is not a pure
human-text false-positive rate.

| construct rule | TP | FN | FP | TN |
| --- | ---: | ---: | ---: | ---: |
| prose/ai-density | 30 | 0 | 1 | 146 |
| prose/ai-fingerprint | 7 | 0 | 0 | 178 |
| prose/ai-rhetoric | 53 | 2 | 0 | 130 |
| prose/chat-artifact | 5 | 0 | 0 | 180 |
| prose/diff-anchored-doc | 10 | 0 | 0 | 175 |
| prose/noun-chain | 4 | 0 | 0 | 46 |
| prose/pr-slop | 16 | 0 | 0 | 16 |
| prose/rhythm-monotony | 16 | 0 | 2 | 113 |

`prose/diff-anchored-doc` has no positive document in the current holdout cell;
small per-split cells are visible in `score-prose.mjs` output and should not be
read as stable rates.

### Composite separation on the internal corpus

`prose/ai-aggregate` labels derive from provenance. This table therefore
measures separation between curator-written AI documents and pinned human
documents; it is not independent authorship-detection evidence.

| split | AI docs | human docs | TP | FN | FP | TN | recall | human max score |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | 87 | 98 | 55 | 32 | 0 | 98 | 63.2% | 1.47 |
| dev | 58 | 66 | 37 | 21 | 0 | 66 | 63.8% | 1.47 |
| holdout | 29 | 32 | 18 | 11 | 0 | 32 | 62.1% | 0.33 |

The 32 misses are mostly documents written to exercise one other mechanism:
PR filler, chat residue, fingerprints, diff anchoring, or RU noun chains. The
composite rule is designed for co-occurring prose evidence, so those misses are
coverage limits rather than contradictions of the per-construct labels.

### Diverse-negative false positives

The 34-document diverse batch has **zero composite false positives** at
threshold 1.50. It has two labeled rule false positives, both on the same
Russian Wikipedia Python excerpt (`prose-neg-diverse-022`):

- `prose/ai-density`: five occurrences of `является/являются` in 216 words.
- `prose/rhythm-monotony`: DEFLATE ratio 0.36 at the boundary.

That excerpt reaches composite score 1.47, only 0.03 below threshold. Two other
Russian reference excerpts score 1.33 and 0.90 through ordinary reference verbs
such as `является`, `позволяет` and `обеспечивает`. This is the clearest
current precision risk: encyclopedic Russian prose can resemble the composite
signal even when no alarm fires.

### Rhythm-signal separation

Lower values are treated as AI-like:

| signal | AI-all mean | AI-slop mean | human mean | AUC all-AI vs human | AUC rhythm-slop vs human |
| --- | ---: | ---: | ---: | ---: | ---: |
| sentence-length CV | 0.187 | 0.074 | 0.451 | 0.928 | 1.000 |
| MATTR-50 | 0.727 | 0.545 | 0.798 | 0.530 | 1.000 |
| DEFLATE ratio | 0.346 | 0.074 | 0.502 | 0.697 | 1.000 |

The perfect rhythm-slop AUC is an artifact of the intentionally repetitive
positive batch. The more informative all-AI comparison is weaker: MATTR is
essentially random (0.530), DEFLATE is modest (0.697), and CV is inflated by
templated positive generation. One human Gin README excerpt and one Russian
reference excerpt are rhythm false positives.

## Aggregate prose scoring calibration

`prose/ai-aggregate` is document scoring rather than a single hard pattern.
Distinct construct signals (rhetoric tags, density-construct presence even below
the hard density threshold, repeated hype lexis, and RU noun chains) receive
saturating weights `sum(1/sqrt(rank))`. Low sentence-length CV and low MATTR-50
add 0.5 each, but a finding requires at least one construct signal; stylometry
alone cannot cross the threshold.

Calibrated threshold: **1.50**. Internal score distribution:

- AI positives: 27 at 0.00, 1 at 1.00, 4 at 1.24, and 55 at or above 1.50.
- Human negatives: 90 at 0.00, 5 at 0.33, 1 at 0.90, 1 at 1.33, and 1 at 1.47.

The human maximum is close to threshold because ordinary Russian reference
verbs receive density weight. The older 0.50 margin claim applied to a smaller,
English-heavy corpus and is no longer valid. External validation humans reached
a lower maximum of 1.00, but that sample does not include Russian reference
prose.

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
positives and the 98 human negatives. They therefore contribute no measured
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
zero of 98 human negatives. Firing AI positives span 6.78-15.05 distinct terms
per 200 words; the repetitive cadence batch has three sparse terms in 386 words
(1.55 per 200) and stays below threshold. No human negative contains more than
one distinct active term. The threshold therefore keeps roughly twofold margin
above the sparse-AI cluster and below the weakest validated positive cluster.
Counting distinct terms rather than occurrences also prevents repetition of one
ordinary word from qualifying.

Current hype-inventory corpus incidence (AI documents/hits, human
documents/hits): `seamless` 8/8 vs 0/0, `robust` 10/10 vs 0/0,
`comprehensive` 27/35 vs 0/0, `streamlined` 5/5 vs 0/0, `elevate` 4/4 vs
0/0, `effortless` 8/8 vs 1/1, `empower` 4/4 vs 1/1, and `leverage` 4/4 vs
1/1. `cutting-edge` and `game-changer` are 0/0 in both cohorts, so they are
legacy-unmeasured rather than validated active lexical evidence. The isolated
human `effortless`/`empower`/`leverage` hits are why single-word binary detection is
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
2. Refresh human negatives with `extract-prose-negatives.mjs` and
   `extract-diverse-negatives.mjs`. Both use network sources, so run them
   manually rather than in CI. Review the diff for bad extraction chunks and
   license-sensitive content before committing.
3. Optionally refresh the external sample with `extract-external-validation.mjs`,
   then run `score-external.mjs --write`. The committed files are compact
   samples; do not commit downloaded source datasets or temporary caches.
4. Run `node tests/quality-corpus/build-corpus.mjs`, inspect the split counts,
   then run both corpus scorers without `--check` and review disagreements.
5. Regenerate the prose baseline only after intended detector or corpus
   changes are committed: use a clean checkout or clean archive of `HEAD`, run
   `node tests/quality-corpus/score-prose.mjs --write` there, copy back
   `prose-baseline.json`, and record material baseline changes in the commit
   body or README.
6. Run `build-corpus.mjs --check`, `score.mjs --check` and
   `score-prose.mjs --check` before committing.

## Methodology limits and non-claims

- Not a random sample of production code or prose. Corpus precision, recall and
  FPR measure agreement with the author's labels, not production rates.
- Construct positives are circular evidence: many were written to contain the
  construct being measured. High per-construct agreement shows that the
  detector implements its specification; it does not independently validate
  that the construct identifies AI authorship.
- AI positives were written for the corpus. They are model-written but not
  observed in the wild; registers and pattern frequencies are curator-chosen.
- The dev/holdout split is positional and was introduced after substantial
  detector iteration. It is useful regression discipline, not a preserved blind
  benchmark.
- Rhythm positives include deliberately uniform generated text. That is useful
  for recall but inflates separation quality; do not read the perfect AUC as
  evidence that rhythm separates real AI prose from human prose.
- Rule-level TN counts mix human negatives with AI-written documents that are
  negative for that particular rule. FPR is therefore a specificity measure on
  the labeled corpus, not a pure human-text false-positive rate.
- Human negatives now include 10 Russian reference excerpts, but that remains a
  small and register-specific sample. The observed RU density and rhythm false
  positives are meaningful warnings, while absence elsewhere is weak evidence.
- Pre-2022 provenance is a strong practical guarantee for these pinned texts,
  but it is still provenance metadata rather than direct authorship evidence.
- PR negative coverage uses real commit messages, not historical PR bodies;
  unverified-test and template-placeholder precision may differ in real PRs.
- Aggregate-rule labels measure provenance separation, not proof that every AI
  positive contains the same construct mixture; recall is coverage of composite
  prose signals.
- RAID/HC3 validation is external and independent of corpus construction, but
  it covers benchmark generations with `attack=none`, much of it QA-style or
  ChatGPT-era text. It does not measure current documentation-writing models.
- No production prevalence estimate exists here. Even externally measured alarm
  counts cannot be converted into real-world precision without that prevalence
  and a representative document sample.
- This evidence does not support claims about hybrid human/AI documents,
  paraphrased or humanized text, adversarial RAID attacks, or real-time
  authorship attribution.
- Prose recall evidence is limited to English and Russian. External recall is
  English-only; other languages are unmeasured rather than known safe.
- Borderline labels are marked in `note`; disagreements are printed, not hidden.
- The comment corpus covers L1 comment rules; prose entries cover only the
  prose layer. Hooks, config, diff routing, native parity and other layers need
  their own oracles.
