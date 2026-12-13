# In-the-wild AI prose measurement

This corpus is independent of the author-generated caricature positives. Artifact-positive entries are included only when a direct chat residue, repeated ChatGPT citation artifacts, an OAICite residue, or a self-referential AI-authorship claim is visible in the pinned public source. Agent-written entries use GitHub App authorship as provenance. The probable tier is circumstantial and is never counted as ground truth.

## Composition

| cohort | docs | registers | languages | provenance evidence |
| --- | --- | --- | --- | --- |
| artifact-positive | 32 | docs-page: 13<br>markdown-doc: 4<br>readme: 15 | en: 30<br>other: 2 | ai-attribution: 5<br>chat-closing-residue: 2<br>chat-opening-residue: 11<br>chatgpt-share-url: 14 |
| agent-written | 28 | commit-message: 2<br>pr-body: 26 | en: 26<br>ru: 2 | agent-commit-author: 2<br>github-app-author: 26<br>in-body-attribution: 16 |
| probable-not-proven | 21 | readme: 21 | en: 20<br>other: 1 | circumstantial only; excluded from ground truth |
| caricature-internal | 87 | blog: 16<br>commit: 8<br>docs: 37<br>pr: 8<br>readme: 18 | en: 41<br>ru: 46 | internal comparison cohort |
| human-internal | 98 | commit: 16<br>conversational-docs: 2<br>conversational-issue: 7<br>docs: 35<br>international-docs: 7<br>marketing: 8<br>readme: 13<br>russian-reference: 10 | en: 88<br>ru: 10 | internal comparison cohort |

## Aggregate detector outcome

Detector source: `f000a9ac2e08b895b38271c23bc1432a4e1db8ea`.

| cohort | docs | aggregate hits | recall/alarm rate | any rule hit | mean score | median | max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| artifact-positive | 32 | 0 | 0.0% | 24 | 0.08 | 0.00 | 1.00 |
| agent-written | 28 | 0 | 0.0% | 0 | 0.00 | 0.00 | 0.00 |
| probable-not-proven | 21 | 2 | 9.5% | 16 | 0.56 | 0.50 | 1.71 |
| caricature-internal | 87 | 55 | 63.2% | 87 | 1.56 | 1.71 | 3.64 |
| human-internal | 98 | 0 | 0.0% | 2 | 0.05 | 0.00 | 1.47 |

The honest proven-positive recall is the union of artifact-positive and agent-written rows: **0/60 (0.0%)** overall and **0/58 (0.0%)** on EN/RU rows at threshold 1.5. The probable tier is reported only as an alarm-rate measurement because authorship is not proven. Human-internal is the existing pinned human corpus, included as a precision-context control rather than an in-the-wild negative sample.

## Per-rule document incidence

| rule | artifact-positive | agent-written | probable-not-proven | caricature-internal | human-internal |
| --- | --- | --- | --- | --- | --- |
| diff-anchored-doc | 0/32 (0.0%) | 0/28 (0.0%) | 0/21 (0.0%) | 10/87 (11.5%) | 0/98 (0.0%) |
| ai-rhetoric | 1/32 (3.1%) | 0/28 (0.0%) | 3/21 (14.3%) | 53/87 (60.9%) | 0/98 (0.0%) |
| rhythm-monotony | 2/32 (6.3%) | 0/28 (0.0%) | 11/21 (52.4%) | 16/87 (18.4%) | 2/98 (2.0%) |
| ai-density | 0/32 (0.0%) | 0/28 (0.0%) | 1/21 (4.8%) | 30/87 (34.5%) | 1/98 (1.0%) |
| ai-aggregate | 0/32 (0.0%) | 0/28 (0.0%) | 2/21 (9.5%) | 55/87 (63.2%) | 0/98 (0.0%) |
| noun-chain | 0/32 (0.0%) | 0/28 (0.0%) | 0/21 (0.0%) | 4/87 (4.6%) | 0/98 (0.0%) |
| pr-slop | 0/32 (0.0%) | 0/28 (0.0%) | 0/21 (0.0%) | 16/87 (18.4%) | 0/98 (0.0%) |
| chat-artifact | 12/32 (37.5%) | 0/28 (0.0%) | 0/21 (0.0%) | 5/87 (5.7%) | 0/98 (0.0%) |
| ai-fingerprint | 11/32 (34.4%) | 0/28 (0.0%) | 0/21 (0.0%) | 7/87 (8.0%) | 0/98 (0.0%) |

## Miss shape

Proven-positive aggregate misses: 60. Of those, 57 have aggregate score 0.00; the rest usually carry isolated weak evidence below the construct-plus-threshold design. Short commit messages are expected misses because the prose layer needs more context than a one-line operational message provides.

## Provenance examples

- [wild-artifact-001](https://github.com/924973292/Awesome-Aerial-Ground-Object-Re-Identification/blob/5495e7d3801cd4d873c822c60e59a21ce1de3e27/README.md) — artifact-positive, readme, score 0.00, rules: none
- [wild-artifact-002](https://github.com/Alex4SSB/ADB-Explorer/blob/315cf80391dfd75a739d39d80fe3a5ca6dc2bfdd/SECURITY.md) — artifact-positive, docs-page, score 0.00, rules: none
- [wild-artifact-003](https://github.com/Bklieger/infinite-bookshelf/blob/400b272175945d35eaefa68aefe9106fa9d7e467/Example_2.md) — artifact-positive, markdown-doc, score 0.00, rules: prose/rhythm-monotony
- [wild-artifact-004](https://github.com/Dev040302/-Flippy-WEb-App/blob/bb735d100ece8fcb84fd09d8c774e5c788311491/README.md) — artifact-positive, readme, score 0.00, rules: prose/chat-artifact
- [wild-artifact-005](https://github.com/Mentra-Community/MentraOS/blob/d7bae7e3f16fe070d8c64bff69c7f855cd5fb97f/COLE_LOG_AUDIT_TODO.md) — artifact-positive, markdown-doc, score 0.00, rules: none
- [wild-artifact-006](https://github.com/Missuo0o/FoodDeliveryBackend/blob/1ea03f2aa197a191babb6842168419ce5fa44722/README.md) — artifact-positive, readme, score 0.00, rules: prose/chat-artifact
- [wild-artifact-007](https://github.com/PB2204/Int64-Node/blob/5afc906e98c2e8d9a3cb21a7907a8caae5800484/LEARN.md) — artifact-positive, docs-page, score 0.00, rules: prose/chat-artifact
- [wild-artifact-008](https://github.com/Rezact/Rezact/blob/74c46dcad7048d23ac94bbbd663ed8a98c6e9ff0/CONTRIBUTING.md) — artifact-positive, docs-page, score 0.00, rules: prose/chat-artifact
- [wild-artifact-009](https://github.com/Solvro/backend-weekly-transcription-bot/blob/36f4e3c011548108a57b1b81be4b6870a624fa0e/README.md) — artifact-positive, readme, score 0.00, rules: none
- [wild-artifact-010](https://github.com/aekoky/dotnet-microservices/blob/0d654188c745e9168710b9d521c6d953ff089fa4/README.md) — artifact-positive, readme, score 0.00, rules: prose/ai-fingerprint
- [wild-artifact-011](https://github.com/aman247av/Mess-Management-System-IIITG/blob/40f50b1714a4b6daea91104201ad1e5a7e5e0f29/INSTALL.md) — artifact-positive, docs-page, score 0.00, rules: prose/chat-artifact
- [wild-artifact-012](https://github.com/chrisokchen/aia-swd/blob/562d8b54db12844d9f01d2057c8f77166e805383/QA.md) — artifact-positive, docs-page, score 0.00, rules: prose/ai-fingerprint

## Comparison caveats

- Caricature-internal incidence is document-level detector incidence on the 87 author-generated positives, not per-construct label recall. It is useful as a like-for-like text-shape comparison only.
- Agent-written rows are the cleanest operational-text measurement because sampling followed app authorship, not detector output. Artifact-tier chat-artifact and ai-fingerprint incidence is partly tautological: those artifacts were selection evidence. The aggregate rule does not count them as sufficient evidence, so the aggregate comparison remains informative.
- The probable tier was selected using measured slop signals; its alarm rate is therefore circular and must not be read as either recall or precision. It is a distribution probe only.
- The artifact corpus is conservative: generic "I hope this helps", mentions of AI generation in papers or websites, prompt collections, fenced prompt examples, and AI-generated-code claims without documentation-authorship evidence are excluded.
- RU artifact-positive prose was sought with Russian chat-residue queries, but the inspected high-ranking hits were overwhelmingly meta-documents about prompt artifacts rather than proven AI-written documentation. Remaining language coverage is reported honestly in the composition table.
- GitHub search ordering is live; committed entries are pinned to commitSHA URLs. Re-running collection reproduces the method, while the committed JSON is the stable measurement corpus.

