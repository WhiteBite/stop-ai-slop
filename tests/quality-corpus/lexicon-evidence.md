# Measured prose lexicon evidence

This table is the evidence ledger for the prose lexical-density tier. It is not a list of banned words. A term is detector evidence only when independent measurement shows strong overuse and the committed human negatives do not show a damaging pattern.

## Sources and reading conventions

| Source | Evidence used | Limitation |
| --- | --- | --- |
| `sloptells.com/tells.md` generated 2026-12-11, fetched 2026-12-12 | register-measured AI-vs-human ratios and lifecycle labels | register-specific; social/advice evidence does not automatically transfer to technical documentation |
| `sam-paech/slop-forensics` | per-model overrepresentation ratio against `wordfreq`; median across the essay and varied-prompt profiles | `wordfreq` is a general-human proxy, not a paired human canon; absence from a top-1000 list is not proof of absence |
| `brandonwise/humanizer` vocabulary tiers | tier corroboration and candidate discovery | curated compilation, not independent measurement; its high opinion of retired 2023 terms is treated as stale |
| committed prose corpus | AI-document/hit count and human-document/hit count in masked body prose | 87 AI positives are author-generated; 64 pre-2022 human negatives are English-heavy and Russian-negative coverage is absent |

Paech ratios below are medians, with profile presence in parentheses such as `72.8 (18/20)`. Every listed ratio is far above the requested 3x floor. Corpus counts are documents/hits, not detector verdicts.

## Accepted detector vocabulary

| Term or class | Measured ratio | Corpus AI | Corpus human | Lifecycle | Detector tier |
| --- | ---: | ---: | ---: | --- | --- |
| `comprehensive` | Paech 37.5 (12/20) | 27/35 | 0/0 | active | core density |
| `crucial` | Paech 66.7 (12/20) | 0/0 | 0/0 | active | core density |
| `pivotal` | Paech 72.8 (18/20) | 0/0 | 0/0 | active | core density |
| `landscape` | Paech 44.0 (10/20) | 5/5 | 0/0 | active | core density |
| `complexity/complexities` | Paech 28.9-97.3 | 24/112 | 0/0 | active | core density |
| `intricate` | Paech 51.8 (13/20) | 0/0 | 0/0 | active | core density |
| `multifaceted` | Paech 604.3 (19/20) | 0/0 | 0/0 | active | core density |
| `transformative` | Paech 116.8 (15/20) | 0/0 | 0/0 | active | core density |
| `nuanced` | Paech 144.4 (18/20) | 0/0 | 0/0 | active | core density |
| `foster/fostering` | Paech 38.2-232.1 | 0/0 | 0/0 | active | core density |
| `underscore` forms | Paech 67.2-272.6 (19/20) | 0/0 | 0/0 | active | core density |
| `seamless` | Paech 55.0 (16/20) | 8/8 | 0/0 | active | core density |
| `robust` | Paech 54.7 (16/20) | 10/10 | 0/0 | active | core density |
| `streamline` forms | Paech 49.3-55.3 | 5/5 | 0/0 | active | core density |
| `enhance` forms | Paech 47.1-65.4 | 0/0 | 0/0 | active | core density |
| `paramount` | Paech 60.2 (7/20) | 0/0 | 0/0 | active | support density |
| `profound` | Paech 85.7 (13/20) | 0/0 | 0/0 | active | support density |
| `vital` | Paech 41.3 (5/20) | 0/0 | 0/0 | active | support density |
| `highlight` forms | Paech 48.8 for `highlights` (3/20) | 0/0 | 0/0 | active | support density |
| `elevate` | Paech 28.2 (4/20) | 4/4 | 0/0 | active | support density |
| `empower` | Paech 41.7 (7/20) | 4/4 | 1/1 | active | support density |
| `leverage` forms | Paech 36.0-162.4 | 4/4 | 1/1 | active | support density |
| `outcomes` | Paech 71.4 (8/20) | 16/16 | 1/1 | active | support density |
| `sustainable` | Paech 47.5 (11/20) | 12/12 | 0/0 | active | support density |
| `additionally` | Paech 52.6 (6/20) | 1/1 | 0/0 | active | support density |
| `furthermore` | Paech 75.1 (10/20) | 1/1 | 0/0 | active | support density |
| `moreover` | Paech 79.8 (9/20) | 1/1 | 1/1 | active | support density |
| `in practice` | sloptells 12x | 0/0 | 0/0 | active | support density |
| `culinary` | sloptells 17x | 0/0 | 0/0 | active | support density |

Curated source lists repeat `multifaceted` in multiple tiers; it is counted once here and once in detector metadata.

## Measured-construct standalone policy

| Construct | External measurement | FP evidence | Detector disposition |
| --- | --- | --- | --- |
| `genuinely` | sloptells x18, near-categorical in matched output | ordinary technical sentences such as “The parser is genuinely deterministic” need no co-occurring rhetoric | aggregate contribution only |
| `(this/it/that) feels like` | sloptells x13; canon is nonzero (0.28/10k) | ordinary experiential or analogical prose can use the frame once | aggregate contribution only |
| `That said,` | sloptells x9.9; matched humans 0.12/10k and canon 0.23/10k | ordinary human balance pivot, especially in reviews and operational notes | aggregate contribution only |
| `the real question/problem/challenge is` | sloptells x21; canon 0.34/10k | narrower reframing frame with stronger measured separation | remains standalone binary |
| `the actual X` | sloptells x9.8 and explicitly marked as appearing in good human writing | narrow noun-frame requirement lowers but does not eliminate register confound | remains standalone binary pending human-corpus evidence |
| `one of those X` | sloptells x6.9, with run-level specificity reported much higher | false-familiarity frame is more marked than a lone intensifier | remains standalone binary |
| `not merely X, but Y` | narrow structural contrast rather than a lexical tell | no measured human hit in the committed corpus | remains standalone binary |
| RU `важно помнить` | no external measured ratio; Russian human negatives are absent | ordinary cautionary documentation uses the frame without hollow conclusion rhetoric | aggregate contribution only |
| `Not because X. Because Y.` | sloptells reports repeated only-in-AI runs, with zero matched-human and canon hits; pooled current rate is low (0.08/10k) and LinkedIn-heavy | fragment-pair grammar is marked outside ordinary technical documentation; corpus hits are 0/0 in both cohorts | standalone binary |
| `here's what/why/the thing` | sloptells x17 peak and repeated only-in-AI runs; matched humans 0.00/10k, canon 0.06/10k; LinkedIn-heavy | broad opener can appear in human documentation, but the measured frame is the payoff-promising opener rather than bare `here is` | standalone binary |
| bare `worth noting/mentioning` | sloptells x9.5-x18 depending on run; matched humans 0.12/10k and canon 0.34/10k | collateral evidence is nonzero and the full `it is worth noting that` frame is already binary | aggregate contribution only; deduplicated when the full frame is present |

This is the measured-vs-practical tension: a high model-vs-human ratio does not by itself make a single ordinary sentence a usable binary finding. Aggregate-only terms still count as construct evidence when independent signals co-occur.

## Retired, rejected, or deferred candidates

| Candidate | Evidence | Corpus measurement | Disposition |
| --- | --- | --- | --- |
| `delve` | Paech 103.7 median in older profile data; sloptells marks current-model lifecycle retired | 0/0 AI, 0/0 human | retired archive metadata; not active in prose lexical density |
| `tapestry` | Paech 63.9 median in older profile data; sloptells retired | 0/0 AI, 0/0 human | retired archive metadata |
| `testament` | Paech 35.8 median in older profile data; sloptells retired | 0/0 AI, 0/0 human | retired archive metadata |
| staccato short-sentence runs | sloptells negative result: current models produce them less often than humans | not implemented | rejected |
| `rather than` | sloptells flagship lexical tell at 4.0x active, but prior corpus review and the lexicon-agent rejection both found it common in human technical writing | 1/1 AI, 0/0 human here | rejected for now: the external flagship evidence conflicts with register-confounded practical FP evidence |
| hedge-adverb pileup | sloptells 2.2x, below the requested ratio floor | human 6 documents, 9 hits | rejected |
| `especially` | sloptells 2.6x, below the requested ratio floor | 0/0 in both cohorts | rejected |
| `a few things/considerations` | sloptells 2.3x, below the requested ratio floor | not separately measured | rejected |
| bare `actual/actually` | sloptells evidence is for narrow emphatic frames | human 6 documents, 8 hits | rejected as a lexical item; narrow construct remains binary rhetoric |
| `navigate` standalone | Paech 73.9-80.0 median, but ordinary human navigation usage is common | human 2 documents, 2 hits | rejected standalone; phrase-level `navigating the complexities` lacks corpus-positive evidence |
| `journey` | no Paech top-list ratio; sloptells evidence is saturated social-register discourse | 0/0 in both cohorts | deferred as phrase/register evidence, not lexical density |
| `realm` | no Paech top-list ratio in the fetched profiles | 0/0 in both cohorts | deferred for lack of measured ratio |
| `operational` | Paech 51.4 median but ordinary technical-documentation vocabulary | 27/120 AI, 0/0 human | rejected under the low-human-canon requirement |
| `scalable/scalability` | Paech 44.4-111.0 but ordinary systems vocabulary | human 1/1 | rejected |
| `resilience` | Paech 100.6 median but ordinary reliability vocabulary | 0/0 in both cohorts | rejected as domain-common |
| `broader` | Paech 73.5 median but broad general English | 0/0 in both cohorts | rejected as domain-common |
| `ensure/ensuring` | Paech 87.1 median but direct human evidence is damaging | human 8 documents, 9 hits | rejected |
| `dynamic` | Paech 36.3 median and direct human hits | human 2 documents, 2 hits | rejected |
| `effortless` | no fetched Paech ratio; legacy corpus positive evidence only | 8/8 AI, 0/0 human | remains legacy hype evidence, not added to the measured lexicon |
| `cutting-edge` | no fetched Paech ratio | 0/0 in both cohorts | legacy-unmeasured; not added |
| `game-changer` | no fetched Paech ratio | 0/0 in both cohorts | legacy-unmeasured; not added |
| widened RU `важный аспект` and broad `широкий спектр` | no external measured ratios; Russian human negatives are absent | not measurable for FP | rejected until a Russian human corpus exists |
| `современный мир` inflection widening | already covered in a narrow binary RU construct | 4/4 AI, no RU human measurement | no expansion without human RU evidence |

## Detector validation on the committed corpus

The implemented lexical component counts distinct active entries once per document. At the committed threshold (30+ words, at least three distinct entries, and at least three distinct entries per 200 words), it fires in 17 of 87 AI-positive documents and zero of 64 human-negative documents. Firing AI positives span 6.78-15.05 distinct terms per 200 words. The repetitive cadence positives contain three sparse terms in 386 words (1.55 per 200) and correctly stay below the density threshold. No human negative contains more than one distinct active term.

The document-level aggregate effect is TP 56/87 to 59/87 with human FP remaining 0/64. The direct `prose/ai-density` TP increase to 30 reflects completion of pre-existing English density labels; because those documents were unlabeled before, it is not a direct detector recall delta.

## Lifecycle rule

`active` entries count once per distinct entry toward lexical density. `fading` is reserved for measured decline and currently has no accepted member. `retired` entries remain visible as evidence history but must not count toward the active density tier. Entries carry a validation date in the detector source so a future session can treat old evidence as suspect instead of assuming a static wordlist is timeless.
