# Structural shape validation

Versioned candidate definitions are measured against deterministic strata-aware dev/holdout assignments (seed `wild-shape-v1`). This is validation on the same discovery cohorts, not a freshly collected independent cohort; it can falsify overfit rules but cannot prove production precision.

## Cohorts

| cohort | dev | holdout | total |
| --- | --- | --- | --- |
| agentPrPositive | 13 | 13 | 26 |
| humanPrNegative | 21 | 21 | 42 |
| artifactDocPositive | 17 | 15 | 32 |
| humanDocNegative | 11 | 9 | 20 |
| canonNegative | 51 | 47 | 98 |

## PR signals

Positive rows are agent-written PR bodies; matched negatives are pre-2022 human PR bodies. Canon98 is supporting evidence only because it is not register-matched.

| signal | AI dev | AI holdout | human PR dev | human PR holdout | canon dev | canon holdout | definition / note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pr-scaffolded-impersonal-bullets | 8/13 (61.5%) | 9/13 (69.2%) | 0/21 (0.0%) | 0/21 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | canonical heading + at least 4 bullets + fewer than 1 first/second-person pronoun per 100 words |
| pr-bold-label-bullet | 4/13 (30.8%) | 4/13 (30.8%) | 0/21 (0.0%) | 0/21 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | any non-checkbox bullet starting with a bold label ending in a colon |
| pr-semicolon-bullet-density | 4/13 (30.8%) | 6/13 (46.2%) | 0/21 (0.0%) | 0/21 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | at least 3 bullets and at least 1 semicolon per 100 words |
| pr-terminal-parallel-bullets | 2/13 (15.4%) | 3/13 (23.1%) | 0/21 (0.0%) | 0/21 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | at least 4 bullets, 80% terminal punctuation, most common first token covers 30% |
| pr-long-substantive-bullets | 3/13 (23.1%) | 5/13 (38.5%) | 0/21 (0.0%) | 0/21 (0.0%) | 1/51 (2.0%) | 1/47 (2.1%) | at least 4 bullets with mean length at least 20 words; not shipped because canon FP exists |
| pr-evidence-specificity | 5/13 (38.5%) | 5/13 (38.5%) | 1/21 (4.8%) | 1/21 (4.8%) | 0/51 (0.0%) | 0/47 (0.0%) | evidence lexicon at least 0.5/100 words plus specificity at least 5/100 words; not shipped because human PR FP exists |
| pr-agent-shape-score | 10/13 (76.9%) | 12/13 (92.3%) | 6/21 (28.6%) | 2/21 (9.5%) | 1/51 (2.0%) | 0/47 (0.0%) | canonical headings + bold-label ratio + terminal-bullet ratio + half evidence density, threshold 2; rejected for human PR FP |
| pr-exploratory-union-upper-bound | 12/13 (92.3%) | 11/13 (84.6%) | 0/21 (0.0%) | 0/21 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | same-cohort union upper bound, not a production rule |
| production: prose/pr-shape | 12/13 (92.3%) | 11/13 (84.6%) | 0/21 (0.0%) | 0/21 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | production advisory rule |

## Production PR actor split

| signal | copilot-swe-agent dev | copilot-swe-agent holdout | devin-ai-integration dev | devin-ai-integration holdout |
| --- | --- | --- | --- | --- |
| production: prose/pr-shape | 3/4 (75.0%) | 4/4 (100.0%) | 9/9 (100.0%) | 7/9 (77.8%) |

## Artifact document signals

Positive rows are artifact-positive documents after production-visible text is measured as-is; matched negatives are full pre-2022 human documents. The small negative cohort is the dominant validity threat.

| signal | artifact+ dev | artifact+ holdout | human doc dev | human doc holdout | canon dev | canon holdout | definition / note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| doc-colon-dense-scaffold | 10/17 (58.8%) | 8/15 (53.3%) | 0/11 (0.0%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | scaffold ratio at least 0.5 and colon density at least 2.5/100 words; not shipped as-is because broad scaffold-plus-colon shape overgeneralizes to intentional reference documents |
| doc-compact-colon-scaffold | 6/17 (35.3%) | 4/15 (26.7%) | 0/11 (0.0%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | at least 100 words, scaffold ratio at least 0.5, colon density at least 4.5/100 words, at least 10 bullets, mean bullet length at most 15 words; conservative production slice |
| doc-structured-bullet-document | 8/17 (47.1%) | 4/15 (26.7%) | 0/11 (0.0%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | at least 40% bullet lines, at least 4 headings, at least 2 colons/100 words |
| doc-many-bullets | 8/17 (47.1%) | 3/15 (20.0%) | 1/11 (9.1%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | at least 25 bullet lines; not shipped because full-document human FP exists |
| doc-specific-scaffold | 5/17 (29.4%) | 4/15 (26.7%) | 0/11 (0.0%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | scaffold ratio at least 0.5, specificity at least 4/100 words, contractions below 0.3/100 words |
| doc-bold-label-bullet | 2/17 (11.8%) | 3/15 (20.0%) | 0/11 (0.0%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | any non-checkbox bullet matching a bold label followed by a colon |
| doc-numbered-instructions | 3/17 (17.6%) | 0/15 (0.0%) | 1/11 (9.1%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | at least 5 bullets with at least 30% numbered; not shipped because full-document human FP exists |
| doc-exploratory-union-upper-bound | 15/17 (88.2%) | 9/15 (60.0%) | 1/11 (9.1%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | same-cohort union upper bound, not a production rule |
| production: prose/doc-shape | 6/17 (35.3%) | 4/15 (26.7%) | 0/11 (0.0%) | 0/9 (0.0%) | 0/51 (0.0%) | 0/47 (0.0%) | production advisory rule |

## Validation discipline

- Production shape rules are advisory/flag evidence only and do not feed `prose/ai-aggregate`.
- The production document rule is a narrower high-specificity slice of the broad colon/scaffold candidate; the broad candidate is retained only for comparison.
- Exploratory unions are upper bounds, not production rules.
- Candidates with any observed negative-cohort FP are not shipped as standalone boolean evidence unless a later frozen composite explicitly accounts for that FP.
- A zero FP result here is weak evidence: the discovery cohorts are small, template-confounded, and not newly collected after feature selection.

