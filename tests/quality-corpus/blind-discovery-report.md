# Blind discovery report: wild AI prose

Status: exploratory corpus analysis only. No detector, baseline, rule, or production semantics were changed. The numbers below are discovery measurements on small pinned cohorts, not validation evidence for shipping thresholds.

## Executive summary

1. **The strongest reproducible signal is register shape, not vocabulary.** Wild agent PR bodies are much more likely than matched human PR bodies to combine canonical PR scaffolding (`Summary`/`What`/`Why`/`Changes`/`Validation`/`Tests`) with several impersonal, parallel, substantive bullets.
2. **There is no single universal agent signature.** Copilot-authored PRs lean toward taxonomic bold-label bullets and uniformly terminated bullets; Devin-authored PRs lean toward canonical scaffolds, long evidence-dense bullets, exact measurements/paths, and semicolon-heavy compaction. A rule tuned to one agent misses much of the other.
3. **The best strict PR-shape rules are implementable with zero dependencies.** A same-cohort union of three strict rules matches 23/26 wild PR bodies (88.5%) with 0/42 matched human PR hits and 0/98 canon hits. Treat this as an overfit upper bound: the rules and thresholds were selected after inspecting the same cohort.
4. **Artifact documents separate more weakly and less credibly.** Colon-dense heading/bullet scaffolds are the best structural family (53.1% incidence at 0/20 full-document human hits), but the full-document human comparison cohort has only 20 documents and the 98-document canon is excerpt/register-mismatched. These features are not ready for production interpretation.
5. **The specificity hypothesis is directionally wrong for PR prose.** Wild agent PRs are usually *more* specific than human PRs, not vaguer: they contain more paths, numbers, measurements, inline code, and evidence claims. This is especially a Devin signature; Copilot specificity is almost perfectly overlapped with humans.
6. **Classic style stereotypes do not survive.** Sentence-length variation, lexical diversity, em-dashes, evaluative adjectives, nominalizations, passive voice, and repeated n-gram density are weak or absent signals in these wild cohorts.

## Corpus and preprocessing

| cohort | size | role | important caveat |
| --- | ---: | --- | --- |
| `wild-agent-written` PR bodies | 26 | proven positive PR register | 8 Copilot, 18 Devin; public app authorship is the evidence |
| English-confidence PR subset | 22 | lexical/keyness analysis | excludes 2 Russian PRs and 2 German PRs whose metadata said `en` |
| `wild-artifact-positive` | 32 | proven positive artifact register | 30 English-confidence; selection evidence makes direct chat/provenance residue partly tautological |
| `wild-probable` | 21 | circumstantial only | not used as proof or in the ranked validation |
| `human-pr-negatives` | 42 | matched human PR negative | pre-2022 PRs from major repositories; still only 42 documents |
| `human-document-negatives` | 20 | structure-preserving full-document negative | pre-2022 README/docs/Markdown documents; too small for strong FP claims |
| prose canon98 | 98 | existing human negative control | excerpts/registers are not matched to full documents or PR bodies |
| human document excerpts | 65 | corpus-shape control | excerpt-versus-full-document length confound |

Canonical comparison text strips direct provenance residue before measurement: Devin session/review/request lines in PR bodies, and pinned chat-artifact/AI-attribution evidence lines in artifact documents. Raw-attribution comparisons remain in `keyness-analysis.json` as controls. Structural tables use all 26 PR bodies and all 32 artifacts as primary because the main shape measurements (bullets, headings, punctuation) are largely language-independent; lexicon-dependent structural features remain English-biased. Lexical keyness tables use the English-confidence subsets.

## Method

- **Keyness:** smoothed log2 frequency ratio, document-frequency contrast, and binary presence AUC for 1–3 grams. Tokenization strips fenced code, tables, links, inline code bodies, issue references, and SHAs so project identifiers do not dominate wording.
- **Structural/discourse analysis:** 98 deterministic features per document covering Markdown shape, bullet geometry, punctuation, specificity, evidence vocabulary, pronouns/modals/contractions, sentence rhythm, parallelism, and document scaffolding.
- **Ranking:** oriented AUC with a small bootstrap interval, Cliff's delta, medians, best-Youden thresholds, and recall under matched-human FPR caps. Canon98 FP is additionally measured at the same threshold.
- **Candidate validation:** concrete strict rules were evaluated as binary document-incidence rules against matched negatives and canon98. `binary AUC` in the validation output is `0.5 + (TPR - FPR) / 2`; it is only a compact incidence-separation measure, not a continuous-model AUC.
- **Qualitative pass:** 14 full samples were read across the four main cells before feature selection: Copilot PRs (`wild-agent-001`, `wild-agent-004`), Devin PRs (`wild-agent-011`, `wild-agent-014`, `wild-agent-015`), artifact documents (`wild-artifact-001`, `wild-artifact-003`, `wild-artifact-013`, `wild-artifact-016`), human PRs (`human-pr-001`, `human-pr-007`, `human-pr-008`), and human documents (`human-doc-001`, `human-doc-006`).

Because 98 features and many hand-checked combinations were tested on small cohorts, multiple-comparison and researcher-degree-of-freedom risk is high. The right use of this report is to choose hypotheses for held-out validation, not to copy thresholds into production.

## Continuous-feature ranking

### PR bodies, all languages

| feature | oriented AUC | 95% interval | Cliff delta | AI median / human median | recall at <=5% matched FPR | canon98 FP at that threshold | reading |
| --- | ---: | --- | ---: | --- | --- | --- | --- |
| `bullet_mean_words` | 0.926 | 0.866-0.973 | 0.852 | 21.7 / 0 | 61.5% at 2.4% FPR | 2/98 | strong continuous shape feature, but humans often have no bullets |
| `pr_agent_shape` | 0.921 | 0.863-0.973 | 0.843 | 2.06 / 0 | 50.0% at 0% FPR | 0/98 | best composite continuous score, not a zero-cost standalone rule |
| `bullet_parallel_start_ratio` | 0.903 | 0.817-0.979 | 0.806 | 0.333 / 0 | 15.4% at 4.8% FPR | 6/98 | useful component; poor strict standalone recall |
| `pronoun_density` | 0.885 | 0.808-0.942 | 0.769 | 0 / 2.52 | 0% under cap | 0/98 | strong orientation but overlapping zeros make a low-FPR threshold impractical |
| `paragraph_mean_words` | 0.882 | 0.804-0.947 | 0.764 | 41.0 / 22.5 | 34.6% at 4.8% FPR | 26/98 | length/register confounded |
| `path_density` | 0.864 | 0.766-0.936 | 0.728 | 1.96 / 0 | 46.2% at 4.8% FPR | 4/98 | strong Devin component, not universal |
| `bullet_terminal_period_ratio` | 0.859 | 0.762-0.952 | 0.718 | 1 / 0 | 0% under cap | 0/98 | excellent component when bullets exist; too sparse alone |
| `impersonal_specificity` | 0.845 | 0.752-0.921 | 0.690 | 13.2 / 2.17 | 42.3% at 4.8% FPR | 8/98 | strong but entangled with task/evidence density |
| `semicolon_density` | 0.780 | 0.665-0.884 | 0.560 | 0.78 / 0 | 42.3% at 4.8% FPR | 1/98 | conjunction with bullet count is cleaner than semicolons alone |

The apparent contradiction between high AUC and low capped-FPR recall is real: ranking separation can be strong while the exact low-FPR tail still overlaps. This is why the report favors interpretable conjunctions over copying raw continuous thresholds.

### Artifact documents, all languages

| feature | oriented AUC | 95% interval | Cliff delta | AI median / human median | recall at <=5% matched FPR | canon98 FP at that threshold | reading |
| --- | ---: | --- | ---: | --- | --- | --- | --- |
| `colon_density` | 0.773 | 0.623-0.884 | 0.547 | 3.29 / 1.79 | 56.2% at 5.0% FPR | 33/98 | best artifact signal, but canon cost is unacceptable |
| `scaffold_ratio` | 0.763 | 0.599-0.917 | 0.525 | 0.659 / 0.282 | 12.5% at 5.0% FPR | 0/98 | clean tail is narrow |
| `present_aux_density` | 0.759 | 0.621-0.878 | 0.519 | 1.35 / 2.69 | 40.6% at 5.0% FPR | 26/98 | inverse register/style feature, not shippable alone |
| `bullet_line_ratio` | 0.749 | 0.583-0.895 | 0.498 | 0.421 / 0.153 | 21.9% at 5.0% FPR | 1/98 | plausible component |
| `specificity_density` | 0.748 | 0.608-0.869 | 0.497 | 4.98 / 1.52 | 40.6% at 5.0% FPR | 16/98 | confounded by tutorial/API documentation style |
| `contraction_density` | 0.741 | 0.617-0.862 | 0.483 | 0 / 0.570 | 0% under cap | 0/98 | inverse sparse feature; absence is not evidence |
| `uncertainty_density` | 0.741 | 0.589-0.868 | 0.481 | 0 / 0.425 | 0% under cap | 0/98 | inverse sparse feature; absence is not evidence |

Artifact CIs are wide and the comparison is structurally fragile. The full-document human cohort is small; the larger canon is excerpt-shaped. The length-overlap sub-cohort preserves the direction but weakens magnitude (for example colon density AUC 0.779 with CI 0.551-0.913), so length is not the whole story, but it is far from controlled.

## Keyness findings

### PR bodies

After provenance stripping, repeated AI-enriched PR wording is an **evidence/completeness register**:

- `evidence` 7/22 AI vs 0/42 human, binary presence AUC 0.659
- `through` 7/22 vs 0/42
- `live` 6/22 vs 0/42
- `remains` 6/22 vs 0/42
- `validation` 5/22 vs 0/42
- `reads`, `names`, `checks` each 5/22 vs 0/42
- smaller repeated clusters: `roster`, `states`, `review`, `measured`

Human-enriched wording is mostly first-person/modal/discourse context:

- `issue` 13/42 human vs 0/22 AI
- `should` 14/42 vs 0/22
- `i` 19/42 vs 1/22
- `we`, `it's` each 12/42 vs 0/22
- `would` 11/42 vs 0/22
- `please`, `will`, `you`, `my` each 8/42 vs 0/22

The human side also contains template phrases (`this pr`, `what kind of change`, `breaking change`), so inverse lexical features should not be treated as AI evidence. Their main use is explanatory: humans negotiate context and uncertainty; agents enumerate completed work and evidence.

### Artifact documents

AI-enriched artifact wording includes `management` (9/30 vs 0/20), `input` and `integration` (8/30 vs 0/20), `update` (7/30 vs 0/20), `advanced`/`table`/`token`/`control` (5/30 vs 0/20), plus phrases such as `clone the repository` (5/30 vs 0/20), `based on` (5/30 vs 0/20), and `here are some` (3/30 vs 0/20). Human-enriched phrases include `you will`, `in order to`, and `a lot of`.

These artifact rows are weaker evidence than the PR rows. They are heavily topic- and genre-confounded (`management`, `input`, `provider`, `token`) and some chat-residue phrases may survive line-level stripping when the pinned evidence line was not the only occurrence. Isolated artifact lexemes should not become detection rules.

## Top implementable features

The table ranks concrete rules by a practical combination of positive incidence, observed matched-negative cost, canon cost, cross-register usefulness, and implementation simplicity. Percentages are same-cohort incidence. `EN` marks a lexical measurement limited to the 22 English-confidence PR bodies.

| rank | feature and strict detection sketch | AI incidence | agent split | matched human FP | canon98 FP | zero-dep implementation |
| ---: | --- | ---: | --- | ---: | ---: | --- |
| 1 | **PR scaffolded impersonal bullets**: at least one canonical heading (`Summary`, `What`, `Why`, `Changes`, `Validation`, `Tests`, `Test plan`, or `Impact`), at least 4 bullets, and fewer than 1 first/second-person pronoun per 100 words | 17/26 (65.4%) | Copilot 25.0%; Devin 83.3% | 0/42 | 0/98 | yes: heading regex + bullet regex + small pronoun lexicon |
| 2 | **PR semicolon-dense bullets**: at least 3 bullets and at least 1 semicolon per 100 words | 10/26 (38.5%) | Copilot 37.5%; Devin 38.9% | 0/42 | 0/98 | yes: punctuation count + bullet count |
| 3 | **Bold-label bullets**: any non-checkbox bullet whose text starts with a bold label ending in a colon, for example `- **Behavior:** ...` | 8/26 PR (30.8%); 5/32 docs (15.6%) | Copilot 62.5%; Devin 16.7% | PR 0/42; docs 0/20 | 0/98 | yes: one Markdown line regex |
| 4 | **Evidence-plus-specificity PRs**: evidence lexicon (`evidence`, `measured`, `measurement`, `exact`, `exactly`, `locally`, `reproducible`, `inventory`, `ratchet`, `boundary`, `boundaries`) at least 0.5/100 words plus specificity at least 5/100 words, where specificity counts numeric tokens, paths/file extensions, inline code spans, and issue refs | 10/26 (38.5%) | Copilot 25.0%; Devin 44.4% | 2/42 (4.8%) | 0/98 | yes: small lexicon + regex counters |
| 5 | **Evidence lexeme** (`evidence` as a word) in English PR prose | 7/22 EN (31.8%) | Copilot 2/8; Devin 5/14 | 0/42 | 0/98 | yes: word-boundary regex |
| 6 | **Long substantive bullets**: at least 4 bullets with mean length at least 20 words | 8/26 (30.8%) | Copilot 0%; Devin 44.4% | 0/42 | 2/98 | yes: bullet extraction + word count |
| 7 | **Terminal parallel bullets**: at least 4 bullets, at least 80% terminal punctuation, and the most common first token covers at least 30% of bullets | 5/26 (19.2%) | Copilot 25.0%; Devin 16.7% | 0/42 | 0/98 | yes: bullet extraction + token normalization |
| 8 | **Colon-dense document scaffold**: headings+bullets+tables cover at least half of content lines and colons occur at least 2.5/100 words | 17/32 docs (53.1%) | artifact cohort is actor-unlabeled | 0/20 | 0/98 | yes: Markdown line classifier + punctuation density |
| 9 | **Structured bullet document**: at least 40% bullet lines, at least 4 headings, and at least 2 colons/100 words | 13/32 docs (40.6%) | actor-unlabeled | 0/20 | 0/98 | yes: Markdown line classifier |
| 10 | **Specific impersonal document scaffold**: scaffold ratio at least 0.5, specificity at least 4/100 words, and contractions below 0.3/100 words | 9/32 docs (28.1%) | actor-unlabeled | 0/20 | 0/98 | yes: classifier + regex counters |

The evidence lexicon in rank 4 is deliberately reported exactly as measured, but words such as `inventory` and `ratchet` are likely Devin/task-specific rather than universal AI wording. Treat that row as a feature-family hypothesis (“evidence claims plus concrete references”), not as a finalized word list.

Watchlist, not top-tier: `bullet_count >= 25` is simpler and reaches 11/32 artifacts, but hits 1/20 full human documents; document bold-label bullets are precise in this sample but only 15.6% incident; `starts with Summary` reaches 57.7% of PRs but hits 9.5% of matched human PRs and therefore cannot stand alone.

## What the strict composites imply

### PR exploratory union

The union of rules 1–3 matches:

- **23/26 wild PR bodies overall (88.5%)**
- Copilot 7/8 (87.5%), Devin 16/18 (88.9%)
- **0/42 matched human PRs**
- **0/98 canon documents**

This is the most important discovery and also the easiest number to misuse. It is a researcher-selected union evaluated on the same small cohort. It shows that the wild positives are highly template-shaped; it does **not** establish an 88.5% production recall or a zero false-positive rate.

The three misses are instructive:

- `wild-agent-004` has 11 nested/taxonomic bullets but no canonical heading and sub-threshold semicolon density.
- `wild-agent-010` and `wild-agent-015` use a canonical heading with only two dense bullets, so the minimum-bullet conjunction misses them. Lowering the bullet threshold adds human-template risk.

### Artifact exploratory union

A union of colon-dense scaffold, structured bullets, many bullets, and bold labels matches:

- **23/32 artifact documents (71.9%)**
- **1/20 full human documents** (`human-doc-006`, the Gin README)
- **0/98 canon excerpts**

The Gin hit matters: dense real-world READMEs already occupy this shape. Artifact detection will need a much larger full-document human corpus before any precision claim is meaningful.

## Agent/register split

### Copilot PR signature

Typical example: `wild-agent-001` opens with a polished one-sentence outcome summary, then `## Changes` and bullets beginning `Added`, `Added`, `Added`, `Updated`, `Integrated`, all terminal-period punctuated. `wild-agent-004` uses nested bold taxonomy labels such as `**Filter model update (UI taxonomy)**` and file-specific sub-bullets.

Quantitatively, Copilot separation is driven by:

- terminal-period bullets: AUC 0.960, median 1 vs 0
- bullet line ratio: AUC 0.933
- parallel bullet starts: AUC 0.933
- bold-label bullets: 5/8 incidence vs 0/42 humans
- specificity density: only AUC 0.507 — **not a Copilot signal**

### Devin PR signature

Typical examples: `wild-agent-011` uses `## What`/`## Why` with long causal measurements and exact counts; `wild-agent-014` compresses several behavioral consequences into long semicolon-linked bullets; `wild-agent-015` has `## Summary` plus two metadata-dense bullets with durations, dimensions, frame rates, file sizes, and input values.

Quantitatively, Devin separation is driven by:

- impersonal specificity: AUC 0.915
- specificity density: AUC 0.878
- path density: AUC 0.874
- numeric density: AUC 0.843
- semicolon density: AUC 0.846
- starts with `Summary`: AUC 0.845, but 9.5% human PR incidence
- scaffolded impersonal bullets: 15/18 incidence

### Human PR counterexamples

Humans do use `## Summary` templates. `human-pr-007` starts with `## Summary` and a checklist; `human-pr-008` also has `## Summary`. Their prose remains more conversational/causal and less uniformly parallel. Therefore heading vocabulary alone is not a detector. The useful signal is the conjunction with impersonal bullet geometry.

## Falsified or weak hypotheses

1. **“AI is vaguer / less specific” — false in this corpus.** Agent PRs are more path-, number-, measurement-, and evidence-dense than human PRs. The effect is strongest for Devin and nearly absent for Copilot, so even the correct direction is actor-specific.
2. **Sentence rhythm/burstiness is not discriminating.** `sentence_words_cv` is AUC 0.503 in PRs and 0.531 in artifacts; sentence entropy is moderate at best in PRs and absent in artifacts.
3. **Lexical diversity is not discriminating.** AUC 0.506 in PRs and 0.555 in artifacts.
4. **Em-dashes are not a useful signal.** AUC 0.654 in PRs but median zero in both cohorts; 0.531 in artifacts.
5. **Evaluative adjectives and benefit-gerund phrasing are weak.** Evaluative adjective AUC is 0.519/0.550 in PRs/artifacts; gerund-benefit density is 0.524/0.510.
6. **Nominalization/passive voice are weak.** Neither provides clean separation in either register.
7. **Inverse human markers are not positive AI evidence.** Low pronouns, low contractions, low uncertainty, and low question density often rank well because humans use them and agents omit them, but their zero-heavy distributions make low-FPR standalone thresholds poor.
8. **Direct provenance/chat residue is tautological in this corpus.** It explains why the artifacts were selected. The useful analysis begins only after stripping it.

## Validity threats

- **Small samples:** 26 positive PRs, 42 human PRs, 32 positive artifacts, only 20 full human documents.
- **Same-cohort threshold selection:** every strict composite and union is exploratory. Fresh held-out data is mandatory.
- **Multiple comparisons:** 98 structural features plus n-grams and hand-selected conjunctions guarantee some inflated winners.
- **Actor confounding:** Copilot and Devin have different house styles. “AI prose” is not one distribution.
- **Repository/task confounding:** agent PRs come disproportionately from small/toy/new repositories; matched human PRs come from major mature repositories. Path/evidence density may measure task type rather than authorship.
- **Artifact selection circularity:** artifacts were found through AI evidence. Even after stripping direct lines, selection favored documents with visible AI generation patterns.
- **Negative mismatch:** canon98 is not a register-matched full-document corpus. A zero canon98 hit is useful supporting evidence but not a production FP estimate.
- **Template confounding:** human PR templates contain headings, checklists, and prompt text. Light-template sensitivity helps but does not remove this problem.
- **Language coverage:** lexical measurements are English-only. Structural measurements include all languages but still use English heading/pronoun/evidence lexicons, so non-English recall is partially under-measured rather than truly language-independent.

## Recommended next validation step

Do not ship these as blocking rules yet. The next wave should:

1. Freeze the exact feature extractor and thresholds from `validate-candidates.mjs` before looking at new data.
2. Collect a fresh held-out cohort of agent-written PRs not used for feature selection, balanced by actor where possible.
3. Collect a larger harder human negative set: modern post-2022 human PRs and full README/docs pages, including dense READMEs like Gin, small toy repositories, and template-heavy PRs.
4. Report recall/FP separately for Copilot, Devin, other agents, English, non-English, PR templates, and document length bands.
5. Treat the features as additive evidence or a score, not independent boolean proof. The artifact features in particular should remain experimental until the full-document negative cohort is much larger.

## Reproducibility

Generated artifacts in this directory:

- `analyze-keyness.mjs` → `keyness-analysis.json`, `keyness-analysis.md`
- `analyze-structural.mjs` → `structural-analysis.json`, `structural-analysis.md`, `structural-document-features.json`
- `validate-candidates.mjs` → `candidate-validation.json`, `candidate-validation.md`

Regenerate with:

```sh
node tests/quality-corpus/analyze-keyness.mjs
node tests/quality-corpus/analyze-structural.mjs
node tests/quality-corpus/validate-candidates.mjs
```
